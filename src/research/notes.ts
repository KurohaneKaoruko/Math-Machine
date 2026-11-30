import { arr, compile, obj, str, oneOf, type Static } from "@earendil-works/pi-schema";
import { parseResearchRecord, PublicReferenceSchema, type PublicResearchNote } from "../domain/research.js";
import { ResearchStore, type ResearchRecord } from "../storage/research-store.js";
import { digest } from "../storage/store.js";
import { checkedPublicSource, inPublicScope, publicReference } from "./references.js";
import { publicSourceStatus } from "./public-current.js";
import { fault } from "../runtime/fault.js";

export const ResearchNoteInputSchema = obj({ epochId: str({ minLength: 1, maxLength: 128 }), routeId: str({ minLength: 1, maxLength: 128 }), authorTaskId: str({ minLength: 1, maxLength: 128 }),
  category: oneOf(["derivation", "experiment", "failure", "gap", "next_step", "summary"]), sourceRefs: arr(PublicReferenceSchema, { minItems: 1, maxItems: 32 }) });
export type ResearchNoteInput = Static<typeof ResearchNoteInputSchema>;
const preview = (value: unknown, limit = 800) => { const text = typeof value === "string" ? value : JSON.stringify(value) ?? ""; return text.length > limit ? `${text.slice(0, limit)}…（公开摘要；完整原文见来源）` : text; };
/** 明确逐字段白名单；绝不把 attempt.output、消息 transcript 或 Provider 私有 thinking 复制为共享记忆。 */
export function describePublicSource(record: ResearchRecord): string {
  const value = record.data;
  switch (record.kind) {
    case "problem": return `原问题 ${record.id} v${value.version}：${preview(value.original)}；义务 ${preview(value.goal.obligations)}`;
    case "branch": return `语义分支 ${record.id}：假设 ${preview(value.assumptions)}；覆盖 ${value.coverage}`;
    case "task": return `任务 ${record.id}：${value.role}；${preview(value.goal)}；执行 ${value.executionStatus}；数学产出 ${value.taskOutcome}`;
    case "plan": return `计划 ${record.id} v${value.version}：${preview(value.reason)}；任务 ${preview(value.taskIds)}`;
    case "claim": return `公开结论 ${record.id} v${value.version}：${preview(value.statement)}；${value.kind}/${value.scope}/${value.validityStatus}；核验 ${value.verificationMethod}；缺口 ${preview(value.coverage.missingObligations)}；公开推导 ${preview(value.derivation)}`;
    case "review": return `审查 ${record.id}：目标 ${value.claimId} v${value.claimVersion}；${value.verdict}；缺口 ${preview(value.gaps)}；建议 ${preview(value.suggestions)}`;
    case "attempt": return `实际尝试 ${record.id}：${value.kind}/${value.origin}/${value.executionStatus}；停止原因 ${value.output?.stopReason ?? "未提供"}；诊断 ${preview(value.error ?? "无")}`;
    case "evidence": return `计算证据 ${record.id}：${value.tool}@${value.toolVersion}；请求 ${preview(value.parameters)}；结果 ${preview(value.result)}；${value.validityStatus}；产物摘要 ${value.sha256}`;
    case "route": return `方法路线 ${record.id}：${value.method}/${value.status}；${preview(value.reason)}；重开条件 ${preview(value.reopenCondition)}`;
    case "epoch": return `研究周期 ${record.id} #${value.number}：${value.phase}；模型请求 ${value.modelRequests ?? 0}；工具调用 ${value.toolExecutions ?? 0}`;
    case "note": return `公开笔记 ${record.id}：${preview(value.summary)}`;
    default: throw new Error("Record is not an authorized public note source");
  }
}
export function recordResearchNote(store: ResearchStore, input: ResearchNoteInput, now = Date.now()) {
  if (!compile(ResearchNoteInputSchema).check(input) || !Number.isSafeInteger(now) || now < 0) throw new Error("Invalid public research note input; private fields are forbidden");
  const result = store.transact("public_research_note_recorded", input, tx => {
    const task = tx.get("task", input.authorTaskId)?.data, route = tx.get("route", input.routeId)?.data, epoch = tx.get("epoch", input.epochId)?.data;
    if (!task || !route || !epoch || task.runId !== tx.head.runId || route.runId !== task.runId || route.problemId !== task.problemId || route.branchId !== task.branchId || epoch.runId !== task.runId || epoch.problemId !== task.problemId || epoch.branchId !== task.branchId) throw new Error("Invalid public research note task/epoch/route scope");
    const scope = { runId: task.runId, problemId: task.problemId, branchId: task.branchId };
    const sources = input.sourceRefs.map(ref => checkedPublicSource(tx, ref, scope));
    const summary = `${input.category === "summary" ? "确定性周期摘要（索引，不是证明）" : "公开研究笔记（来源索引，不提升结论等级）"}\n${sources.map(describePublicSource).join("\n")}`;
    const note = parseResearchRecord("PublicResearchNote", { schemaVersion: 1, id: `note-${digest(input)}`, ...scope, ...input, summary, scope: `仅适用于问题 ${task.problemId} 的语义分支 ${task.branchId}；假设和结论等级以原始来源为准`, validityGeneration: tx.head.validityGeneration, createdAt: new Date(now).toISOString() });
    tx.put("note", note.id, note, 0);
    for (const ref of input.sourceRefs) {
      tx.link("note", note.id, "public_source", ref.kind, ref.id);
      if (["claim", "evidence", "task", "note"].includes(ref.kind)) tx.link("note", note.id, "depends_on", ref.kind, ref.id);
    }
    return note;
  }, { actionKey: `public-note:${digest(input)}` });
  fault("research_note_committed"); return result;
}
export function recordEpochSummary(store: ResearchStore, input: Omit<ResearchNoteInput, "category" | "sourceRefs"> & { sources: { kind: ResearchNoteInput["sourceRefs"][number]["kind"]; id: string }[] }, now = Date.now()) {
  const sourceRefs = store.readView(view => {
    const context = { head: view.head(), get: view.get };
    return [{ kind: "epoch" as const, id: input.epochId }, { kind: "route" as const, id: input.routeId }, ...input.sources].map(source => publicReference(context, source.kind, source.id));
  });
  return recordResearchNote(store, { epochId: input.epochId, routeId: input.routeId, authorTaskId: input.authorTaskId, category: "summary", sourceRefs }, now);
}
/** 同分支的有限公开索引读取；当前性投影由 note validity 层补充，历史正文不变。 */
export function readResearchNotes(store: ResearchStore, scope: { runId: string; problemId: string; branchId: string }, category?: PublicResearchNote["category"], limit = 10) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 || category !== undefined && !["derivation", "experiment", "failure", "gap", "next_step", "summary"].includes(category)) throw new Error("Invalid public research note query limit/category");
  return store.readView(view => {
    if (view.head().runId !== scope.runId || !inPublicScope(view.get("branch", scope.branchId)?.data, "branch", scope)) throw new Error("Invalid public research note query scope");
    const rows = store.db.prepare(`SELECT id FROM records WHERE kind='note' AND problem_id=? AND branch_id=? ${category === undefined ? "" : "AND json_extract(data,'$.category')=?"} ORDER BY sequence DESC,id LIMIT ?`).all(scope.problemId, scope.branchId, ...(category === undefined ? [] : [category]), limit) as unknown as { id: string }[];
    const access = { head: view.head(), get: view.get };
    return rows.map(row => { const record = view.get<PublicResearchNote>("note", row.id)!; return { ...record, ...publicSourceStatus(access, publicReference(access, "note", record.id), scope) }; });
  });
}
