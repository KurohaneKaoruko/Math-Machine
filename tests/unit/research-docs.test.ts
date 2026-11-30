import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { parseConfig } from "../../src/runtime/config.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { tmpdir } from "node:os";
import { parseResearchRecord } from "../../src/domain/research.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { initializeResearchAuthorization, applyResourceGrant, auditResearchAuthorization } from "../../src/research/authorization.js";
import { reserveResearch, settleResearch } from "../../src/research/budget.js";
import { researchHead } from "../fixtures/research.js";
import { RESEARCH_READ_KINDS } from "../../src/research/read.js";
import { mathRegistry } from "../../src/tools/registry.js";

test("continuous research documentation configurations match the policy schema", () => {
  const document = readFileSync("docs/continuous-research.md", "utf8");
  const configs = [...document.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m => parseConfig(JSON.parse(m[1]!)));
  assert.ok(configs.length >= 2);
  const continuous = resolveExecutionPolicy(configs[0]!, "research");
  assert.equal(continuous.mode, "continuous"); assert.equal(continuous.epoch.activeTimeLimitMs, 120000);
  assert.equal(continuous.activeTimeLimitMs, null); assert.equal(continuous.context.maxBytes, 65536);
  assert.equal(continuous.storage.minFreeBytes, 67108864); assert.equal(continuous.allowUnboundedSpend, false);
  assert.equal(resolveExecutionPolicy(configs[1]!, "research").mode, "bounded");
  for (const boundary of ["结构化数学 JSON", "不保证任意数学问题最终可解", "不代表同意无限收费", "schemaVersion: 2", "未执行"]) assert.ok(document.includes(boundary), boundary);
});
test("research storage documentation names both formats, incremental boundaries and valid links", () => {
  const document = readFileSync("docs/storage.md", "utf8");
  for (const text of ["schema 1", "schema 2", "record_versions", "commits", "固定提交水位", "全历史", "64MiB", "最后可靠提交", "不复制数据库"]) assert.ok(document.includes(text), text);
  for (const path of ["docs/storage.md", "docs/continuous-research.md", "docs/budgets.md", "docs/verification.md", "docs/runtime-contracts.md", "docs/coordination.md", "docs/math-tools.md", "docs/workflows.md"]) {
    const body = readFileSync(path, "utf8");
    for (const [, href] of body.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      if (/^(?:https?:|#)/.test(href!)) continue;
      assert.ok(existsSync(resolve(dirname(path), href!.split("#")[0]!)), `${path}: ${href}`);
    }
  }
});
test("controller workflow documents global gates, separate outcomes and explicit process recovery with executable fixtures", () => {
  const document = readFileSync("docs/workflows.md", "utf8");
  for (const word of ["```mermaid", "同一事务", "partial", "waiting_retry", "awaiting_capability", "suspensionReason", "terminationReason", "显式 resume", "虚拟控制器时钟", "公共", "已接通"]) assert.ok(document.includes(word), word);
  for (const file of ["research-controller", "research-engine", "research-gate", "research-idle", "research-lifecycle"]) assert.ok(document.includes(`${file}.test.js`), file);
});
test("memory and read-tool documentation matches registered metadata, default limits and role whitelists", () => {
  const memory = readFileSync("docs/continuous-research.md", "utf8"), tools = readFileSync("docs/math-tools.md", "utf8");
  for (const term of ["actual", "完整 payload", "工具 schema", "私有 thinking", "current=false", "context_capacity", "新 Pi Agent"]) assert.ok(memory.includes(term) || term === "actual" && memory.includes("实际"), term);
  for (const kinds of Object.values(RESEARCH_READ_KINDS)) for (const kind of kinds) assert.ok(tools.includes(kind), kind);
  const policy = resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research");
  for (const value of [policy.context.maxBytes, policy.context.readLimit, policy.context.maxReadsPerTask, policy.context.readTimeoutMs]) assert.ok(tools.includes(String(value)), String(value));
  const store = new ResearchStore(mkdtempSync(resolve(tmpdir(), "mm-reader-docs-")));
  try {
    store.initialize(researchHead("run-reader-docs"));
    const metadata = mathRegistry(store).available(); assert.deepEqual(metadata.map(tool => tool.id), ["math_calculate", "research_read"]);
    const reader = metadata.find(tool => tool.id === "research_read")!; assert.equal(reader.verificationMethod, "none"); assert.equal(reader.permissions.network, false); assert.deepEqual(reader.permissions.files, []);
  } finally { store.close(); }
});
test("coordination documents fairness, scoped stagnation and structural fingerprint limitations", () => {
  const text = readFileSync("docs/coordination.md", "utf8");
  for (const term of ["每五次", "16 条", "只冷却当前路线", "60 秒", "15 分钟", "sourceRefs", "语义等价", "bounded", "lastProgressAt"]) assert.ok(text.includes(term), term);
});
test("shared verification and Pi contracts document scope, generations and evidence sources", () => {
  const verification = readFileSync("docs/verification.md", "utf8"), runtime = readFileSync("docs/runtime-contracts.md", "utf8");
  for (const text of ["schema 1", "schema 2", "validityGeneration", "originalNegation", "附加", "32", "历史审查"]) assert.ok(verification.includes(text) || text === "附加" && verification.includes("额外假设"), text);
  for (const text of ["1.7.0", "executeRole", "epochId", "maxRetries", "10 秒", "未知", "faux"]) assert.ok(runtime.includes(text), text);
});
test("documented budget and grant samples parse and extend retained cumulative usage", () => {
  const json = [...readFileSync("docs/budgets.md", "utf8").matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!));
  assert.equal(json.length, 2);
  const policy = resolveExecutionPolicy(parseConfig(json[0]), "research"), grant = parseResearchRecord("ResourceGrant", json[1]);
  const store = new ResearchStore(mkdtempSync(resolve(tmpdir(), "mm-budget-docs-")));
  try {
    store.initialize(researchHead(grant.runId)); initializeResearchAuthorization(store, policy);
    store.transact("scopes", {}, tx => { tx.put("branch", "b", { runId: tx.head.runId }); tx.put("epoch", "e", { runId: tx.head.runId, branchId: "b", phase: "created" }); });
    const reservation = reserveResearch(store, { branchId: "b", epochId: "e", kind: "model", demand: { modelRequests: 1, tokens: 1000 } });
    settleResearch(store, reservation, null, "unknown_usage");
    store.transact("pause", {}, tx => { tx.head.lifecycle = "paused"; });
    applyResourceGrant(store, grant); assert.equal(store.usage("global", grant.runId).tokens, 1000);
    assert.equal(store.head().authorizationVersion, 1); assert.equal(store.head().lifecycle, "paused");
    auditResearchAuthorization(store); store.audit();
  } finally { store.close(); }
});
