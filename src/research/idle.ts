import { setTimeout as delay } from "node:timers/promises";
import { type ResearchRoute, type PublicReference } from "../domain/research.js";
import { ResearchStore } from "../storage/research-store.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { proposeResearchRoute } from "./agenda.js";
import { transitionResearchClock, checkResearchTime, MAX_TIMER_DELAY_MS } from "./clock.js";
import { openResearchEpoch } from "./controller.js";
import { evaluateResearchCompletion } from "./completion.js";
import { prepareResearchSemantics } from "./semantics.js";
import { agendaRefreshState } from "./route-cooling.js";
import { publicReference } from "./references.js";
import { assertResearchValidity } from "./validity.js";
import { suspendResearch, assertResearchLifecycle } from "./lifecycle.js";
import { researchAbortable } from "./lifetime.js";
export { suspendResearch } from "./lifecycle.js";

export interface ResearchIdleOptions {
  signal?: AbortSignal; now?: () => number;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}
export async function waitForResearchWake(store: ResearchStore, options: ResearchIdleOptions) {
  const now = options.now ?? Date.now;
  while (store.head().lifecycle === "waiting_retry") {
    options.signal?.throwIfAborted(); const head = store.head(), at = Date.parse(head.nextWakeAt!);
    if (!Number.isFinite(at)) throw new Error("Missing persisted research wake time");
    store.readView(view => checkResearchTime({ head: view.head(), get: view.get }, null, now()));
    const milliseconds = Math.max(0, at - now());
    if (milliseconds) { await researchAbortable((options.sleep ?? ((ms, signal) => delay(ms, undefined, { signal })))(Math.min(milliseconds, MAX_TIMER_DELAY_MS), options.signal), options.signal); continue; }
    store.transact("research_automatic_wake", { nextWakeAt: head.nextWakeAt }, tx => {
      if (tx.head.lifecycle !== "waiting_retry" || tx.head.nextWakeAt !== head.nextWakeAt) throw new Error("Research wake cursor changed");
      tx.head.lifecycle = "running"; tx.head.suspensionReason = null; tx.head.nextWakeAt = null; assertResearchLifecycle(tx.head);
    });
  }
}
export function seedResearchAgenda(store: ResearchStore) {
  const coverage = prepareResearchSemantics(store), completion = evaluateResearchCompletion(store);
  for (const leaf of coverage.leaves) {
    if (!completion.remainingBranches.includes(leaf.branchId)) continue;
    const existing = store.db.prepare("SELECT id FROM records WHERE kind='route' AND problem_id=? AND branch_id=? LIMIT 1").get(leaf.problemId, leaf.branchId);
    if (existing) continue;
    const problem = store.get("problem", leaf.problemId)!.data;
    proposeResearchRoute(store, { problemId: leaf.problemId, branchId: leaf.branchId, goal: problem.goal.statement, method: "direct", parameters: { originalGoal: true }, assumptions: leaf.assumptions, dependsOn: [], reason: "必要语义分支的初始研究议程；数学接受仍需独立门禁", obligation: problem.goal.obligations[0], sourceRefs: [] }, `semantic-seed:${leaf.branchId}`);
  }
}
/** 能力等待只接受实际门禁诊断；模型的不会做和单独的冷却不构成能力证明。 */
export function classifyResearchIdle(store: ResearchStore) {
  const coverage = prepareResearchSemantics(store), completion = evaluateResearchCompletion(store);
  if (coverage.questions.length) return { kind: "input" as const, reason: "unresolved_original_interpretation", requiredAction: `明确原问题歧义：${coverage.questions.join("；")}`, affectedIds: [coverage.rootProblemId], sourceRefs: [] };
  if (coverage.uncovered) return { kind: "resource" as const, reason: "required_semantic_coverage_capacity", requiredAction: "必要语义情形超过当前分支容量；明确缩小为所需的显式问题解释，或以更充分的受信配置创建新运行；不能把已覆盖部分称为整体完成", affectedIds: coverage.leaves.map(leaf => leaf.branchId), sourceRefs: [] };
  const sources: PublicReference[] = [];
  for (const leaf of coverage.leaves.filter(leaf => completion.remainingBranches.includes(leaf.branchId))) {
    const problem = store.get("problem", leaf.problemId)!.data;
    if (problem.operation !== "prose" || problem.expression || problem.rhs || problem.predicate) return null;
    const ready = store.db.prepare("SELECT id FROM records WHERE kind='route' AND problem_id=? AND branch_id=? AND status IN ('ready','active') LIMIT 1").get(leaf.problemId, leaf.branchId);
    if (ready) return null;
    const subgoals = store.db.prepare("SELECT id FROM records WHERE kind='route' AND problem_id=? AND branch_id=? AND status IN ('cooling','blocked') AND json_extract(data,'$.method') IN ('experiment','counterexample','lemma','cases','rewrite','construction','other') LIMIT 1").get(leaf.problemId, leaf.branchId);
    if (subgoals) return null;
    const diagnosed = store.db.prepare("SELECT id FROM records INDEXED BY records_scope WHERE kind='claim' AND problem_id=? AND branch_id=? AND json_extract(data,'$.validityStatus')='current' AND EXISTS (SELECT 1 FROM json_each(json_extract(data,'$.coverage.missingObligations')) WHERE value='unsupported_original_goal_certificate') ORDER BY sequence DESC,id LIMIT 1").get(leaf.problemId, leaf.branchId) as { id: string } | undefined;
    if (!diagnosed) return null;
    const claim = store.get("claim", diagnosed.id)!.data;
    if (!["skeptic", "verifier"].every(role => claim.reviewIds.some((id: string) => { const review = store.get("review", id)?.data, author = review && store.get("task", review.authorTaskId)?.data; return author?.role === role && review.claimId === claim.id && review.claimVersion === claim.version; }))) return null;
    sources.push(store.readView(view => publicReference({ head: view.head(), get: view.get }, "claim", diagnosed.id)));
  }
  return sources.length ? { kind: "capability" as const, reason: "missing_executable_proof_certificate", requiredAction: "尚缺通用文字证明的可执行验证后端；当前输入没有结构化谓词或表达式可开展 worker 实验，已知路线已诊断且无就绪子目标。可提供明确结构化子目标；安装新证明后端需另行变更，普通恢复不授权加载插件", affectedIds: completion.remainingBranches, sourceRefs: sources } : null;
}
export async function resolveResearchIdle(store: ResearchStore, options: ResearchIdleOptions) {
  const now = options.now ?? Date.now; options.signal?.throwIfAborted();
  const blocker = classifyResearchIdle(store);
  if (blocker) { suspendResearch(store, blocker, now()); return null; }
  // 固定窗口的拒绝可能仍留下其他就绪路线；在分批调度清理后再决定刷新。
  while (store.db.prepare("SELECT id FROM records WHERE kind='agenda' AND status='ready' LIMIT 1").get()) {
    options.signal?.throwIfAborted(); const epoch = openResearchEpoch(store, now()); if (epoch) return epoch;
  }
  const refresh = agendaRefreshState(store);
  if (now() < refresh.nextRefreshAt) {
    store.transact("research_agenda_refresh_wait", { nextWakeAt: refresh.nextRefreshAt }, tx => {
      assertResearchValidity(tx); if (!["created", "running"].includes(tx.head.lifecycle)) throw new Error("Research control forbids exploration wait");
      transitionResearchClock(tx, false, tx.head.currentEpochId, now()); tx.head.lifecycle = "waiting_retry"; tx.head.nextWakeAt = new Date(refresh.nextRefreshAt).toISOString(); tx.head.suspensionReason = "agenda_refresh_cooldown"; tx.head.terminationReason = null; assertResearchLifecycle(tx.head);
    });
    await waitForResearchWake(store, options); if (store.head().lifecycle !== "running") return null;
  }
  const previous = store.get("scope_status", "agenda-refresh-route-cursor")?.data.after ?? "";
  const find = (after: string) => store.db.prepare("SELECT id FROM records WHERE kind='scope_status' AND status='route_refresh_available' AND id>? ORDER BY id LIMIT 16").all(after) as unknown as { id: string }[];
  const candidates = [...find(previous), ...find("")];
  for (const row of candidates) {
    const marker = store.get("scope_status", row.id)!.data, route = store.get<ResearchRoute>("route", marker.routeId)!.data;
    if (store.get("scope_status", domainMetadataId("routeCooldown", route.id))?.data.failureClass === "permanent") continue;
    if (!prepareResearchSemantics(store).leaves.some(leaf => leaf.branchId === route.branchId)) continue;
    store.transact("research_agenda_refresh_cursor", { after: row.id }, tx => tx.put("scope_status", "agenda-refresh-route-cursor", { runId: tx.head.runId, after: row.id }));
    return openResearchEpoch(store, now(), route.id);
  }
  suspendResearch(store, { kind: "configuration", reason: "no_automatically_retriable_route", requiredAction: "当前路线均存在须显式修正的永久条件；请核对配置／权限和已记录的路线诊断，普通新周期不能洗白永久失败", affectedIds: [], sourceRefs: [] }, now());
  return null;
}
