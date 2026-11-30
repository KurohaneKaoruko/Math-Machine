import { digest } from "../storage/store.js";
import type { ResearchStore, ResearchTransaction } from "../storage/research-store.js";
import type { ExecutionPolicy } from "./policy.js";
import { parseResearchRecord, type ResourceGrant } from "../domain/research.js";
import { METRICS, validateBudget } from "../runtime/budget.js";
import { validatePricing } from "../runtime/pricing.js";
import { fault } from "../runtime/fault.js";
import { ResearchStorageCapacity } from "../storage/research-capacity.js";

export interface ResearchAuthorization {
  schemaVersion: 1; id: string; runId: string; version: number; configurationDigest: string;
  previousDigest: string; grantId: string | null; grantDigest: string | null;
  grant: ResourceGrant | null;
  policy: ExecutionPolicy; digest: string;
}
export function sealAuthorization(value: Omit<ResearchAuthorization, "digest">): ResearchAuthorization { return { ...value, digest: digest(value) }; }
export function readAuthorization(transaction: Pick<ResearchTransaction, "head" | "get">): ResearchAuthorization {
  const head = transaction.head;
  const record = transaction.get<ResearchAuthorization>("authorization", `authorization-${head.authorizationVersion}`);
  if (!record) throw new Error("Missing research resource authorization");
  const { digest: hash, ...content } = record.data;
  if (hash !== digest(content) || content.schemaVersion !== 1 || content.runId !== head.runId || content.version !== head.authorizationVersion || content.configurationDigest !== head.configurationDigest) throw new Error("Research authorization integrity mismatch");
  return structuredClone(record.data);
}
export function initializeResearchAuthorization(store: ResearchStore, policy: ExecutionPolicy) {
  if (policy.mode !== "continuous") throw new Error("Research storage requires continuous authorization");
  return store.transact("authorization_created", {}, tx => {
    if (tx.head.authorizationVersion !== 0 || tx.get("authorization", "authorization-0")) throw new Error("Research authorization already initialized");
    const authorization = sealAuthorization({ schemaVersion: 1, id: "authorization-0", runId: tx.head.runId, version: 0, configurationDigest: tx.head.configurationDigest, previousDigest: "0".repeat(64), grantId: null, grantDigest: null, grant: null, policy: structuredClone(policy) });
    tx.put("authorization", authorization.id, authorization, 0); return authorization;
  }).result;
}
function expanded(previous: number | null, next: number | null) { return next === null || previous !== null && next >= previous; }
function amendedPolicy(store: ResearchStore, previous: ExecutionPolicy, grant: ResourceGrant, tx: Pick<ResearchTransaction, "head" | "get" | "usage">): ExecutionPolicy {
  const policy = structuredClone(previous);
  if (grant.budget) {
    validateBudget(grant.budget);
    const used = tx.usage("global", tx.head.runId);
    const branchMax = store.db.prepare("SELECT metric,MAX(amount) AS amount FROM usage_totals WHERE level='branch' GROUP BY metric").all() as unknown as { metric: typeof METRICS[number]; amount: number }[];
    for (const level of ["global", "branch"] as const) for (const metric of METRICS) {
      const limit = grant.budget[level][metric], consumed = level === "global" ? used[metric] : branchMax.find(row => row.metric === metric)?.amount ?? 0;
      if (!expanded(previous.budget[level][metric], limit) || limit !== null && limit + 1e-10 < consumed) throw new Error(`ResourceGrant must expand cumulative ${level}.${metric} and cover retained usage`);
    }
    if (previous.provider.mode === "live" && grant.budget.global.costUsd === null && !previous.allowUnboundedSpend) throw new Error("ResourceGrant cannot imply unlimited live spending consent");
    policy.budget = structuredClone(grant.budget);
  }
  if (grant.activeTimeLimitMs !== undefined) {
    if (!expanded(previous.activeTimeLimitMs, grant.activeTimeLimitMs) || grant.activeTimeLimitMs !== null && grant.activeTimeLimitMs < tx.head.clock.activeMs) throw new Error("ResourceGrant cannot reduce cumulative active time");
    policy.activeTimeLimitMs = grant.activeTimeLimitMs;
  }
  if (grant.deadline !== undefined) {
    if (!expanded(previous.deadline === null ? null : Date.parse(previous.deadline), grant.deadline === null ? null : Date.parse(grant.deadline))) throw new Error("ResourceGrant cannot shorten the absolute deadline");
    policy.deadline = grant.deadline;
  }
  if (grant.context) {
    for (const key of Object.keys(grant.context) as (keyof typeof grant.context)[]) if (grant.context[key] < previous.context[key]) throw new Error(`ResourceGrant cannot reduce context.${key}`);
    policy.context = structuredClone(grant.context);
  }
  if (grant.storage) {
    if (!expanded(previous.storage.maxStorageBytes, grant.storage.maxStorageBytes) || grant.storage.minFreeBytes > previous.storage.minFreeBytes || grant.storage.maxStorageBytes !== null && grant.storage.maxStorageBytes < (store.readOnly ? new ResearchStorageCapacity(store.directory).measure() : store.measureStorage()).usedBytes) throw new Error("ResourceGrant storage must cover retained data and not reduce capacity");
    policy.storage = structuredClone(grant.storage);
  }
  if (grant.pricing) {
    if (previous.provider.mode !== "live") throw new Error("ResourceGrant cannot assign live pricing to Mock origin");
    validatePricing(grant.pricing, { provider: previous.provider.provider, id: previous.provider.model });
    policy.pricing = structuredClone(grant.pricing);
  }
  return policy;
}
/** 在独占恢复锁下只读预检；无效授权在打开写者或对账前拒绝。 */
export function previewResourceGrant(store: ResearchStore, value: unknown): ExecutionPolicy {
  const grant = parseResearchRecord("ResourceGrant", value);
  return store.readView(view => {
    const head = view.head(), current = readAuthorization({ head, get: view.get });
    if (grant.runId !== head.runId || !["paused", "awaiting_resource", "awaiting_input", "awaiting_capability"].includes(head.lifecycle)) throw new Error("ResourceGrant requires the same inactive resumable research run");
    const prior = store.db.prepare("SELECT sequence FROM unique_actions WHERE key=?").get(`grant-${digest(grant.grantId)}`) as { sequence: number } | undefined;
    if (prior) { const action = store.commits(prior.sequence - 1, 1)[0]?.action; if (!action || action.inputDigest !== digest({ type: "resource_granted", payload: store.sanitize(grant) })) throw new Error("Research action key payload conflict"); return current.policy; }
    if (grant.expectedVersion !== head.authorizationVersion) throw new Error("ResourceGrant authorization version conflict");
    return amendedPolicy(store, current.policy, grant, { head, get: view.get, usage: view.usage });
  });
}
export function applyResourceGrant(store: ResearchStore, value: unknown) {
  const grant = parseResearchRecord("ResourceGrant", value), key = `grant-${digest(grant.grantId)}`;
  // 已确认的用户容量补充可用于写入授权本身；不得因旧容量不足而要求先越权扩额。
  if (grant.storage) {
    const prospective = store.readView(view => {
      const head = view.head(), previous = readAuthorization({ head, get: view.get });
      if (grant.expectedVersion !== head.authorizationVersion) return previous.policy.storage;
      if (grant.runId !== head.runId || !["paused", "awaiting_resource", "awaiting_input", "awaiting_capability"].includes(head.lifecycle)) throw new Error("ResourceGrant requires the same inactive resumable research run");
      return amendedPolicy(store, previous.policy, grant, { head, get: view.get, usage: view.usage }).storage;
    });
    store.setStorageLimits(prospective);
  }
  try {
    const result = store.transact("resource_granted", grant, tx => {
    if (grant.runId !== tx.head.runId) throw new Error("ResourceGrant run scope mismatch");
    if (!["paused", "awaiting_resource", "awaiting_input", "awaiting_capability"].includes(tx.head.lifecycle)) throw new Error("ResourceGrant requires an inactive resumable research run");
    if (grant.expectedVersion !== tx.head.authorizationVersion) throw new Error("ResourceGrant authorization version conflict");
    if (!Number.isSafeInteger(grant.expectedVersion + 1)) throw new Error("ResourceGrant version capacity exhausted");
    const previous = readAuthorization(tx), version = previous.version + 1;
    const policy = amendedPolicy(store, previous.policy, grant, tx);
    const authorization = sealAuthorization({ schemaVersion: 1, id: `authorization-${version}`, runId: tx.head.runId, version, configurationDigest: tx.head.configurationDigest, previousDigest: previous.digest, grantId: grant.grantId, grantDigest: digest(grant), grant, policy });
    tx.put("authorization", authorization.id, authorization, 0); tx.head.authorizationVersion = version;
    return authorization;
    }, { actionKey: key, emergencyCheckpoint: true });
    fault("research_grant_committed"); return result;
  } finally {
    // 重复旧 grant 或事务回滚均不能把本进程容量退回旧授权、留下未提交授权。
    const effective = store.readView(view => readAuthorization({ head: view.head(), get: view.get }));
    store.setStorageLimits(effective.policy.storage);
  }
}
export function auditResearchAuthorization(store: ResearchStore) {
  return store.readView(view => {
    const head = view.head(); let previous = "0".repeat(64), count = 0;
    for (let version = 0; version <= head.authorizationVersion; version++) {
      const record = view.get<ResearchAuthorization>("authorization", `authorization-${version}`);
      if (!record || record.revision !== 1) throw new Error("Research authorization history integrity mismatch");
      const authorization = readAuthorization({ head: { ...head, authorizationVersion: version }, get: view.get });
      if (authorization.previousDigest !== previous || version === 0 && (authorization.grant !== null || authorization.grantId !== null || authorization.grantDigest !== null)) throw new Error("Research authorization chain integrity mismatch");
      if (version > 0) {
        const grant = parseResearchRecord("ResourceGrant", authorization.grant);
        if (grant.runId !== head.runId || grant.expectedVersion !== version - 1 || authorization.grantId !== grant.grantId || authorization.grantDigest !== digest(grant)) throw new Error("Research grant chain integrity mismatch");
      }
      previous = authorization.digest; count++;
    }
    return { authorizations: count, version: head.authorizationVersion, digest: previous };
  });
}
