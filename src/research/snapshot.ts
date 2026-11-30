import { parseResearchRecord, type ResearchSnapshot } from "../domain/research.js";
import { ResearchStore, type RecordKind } from "../storage/research-store.js";
import { publicSourceStatus } from "./public-current.js";
import { publicReference } from "./references.js";
import { researchValidity } from "./validity.js";
import { SEMANTIC_COVERAGE_ID, type SemanticCoverage } from "./semantics.js";
import { obligationCovered } from "./progress.js";
import { emptyUsage } from "../storage/research-ledger.js";

/** 可选工作集总计最多 128 条／64KiB；必要原问题不被截断，所有历史仍由稳定页读取。 */
export function researchSnapshot(store: ResearchStore): ResearchSnapshot {
  return store.readView(view => {
    const head = view.head(), access = { head, get: view.get }, originalProblem = view.get("problem", head.rootProblemId)?.data;
    if (!originalProblem) throw new Error("Missing original problem in research snapshot");
    const pending = researchValidity(access).pendingJobs > 0;
    let records = 0, bytes = 0, coverageTruncated = false;
    const recent = (kind: RecordKind, limit: number, filter = "", parameters: (string | number)[] = []) => {
      const rows = store.db.prepare(`SELECT id FROM records WHERE kind=? ${filter} ORDER BY sequence DESC,id LIMIT ?`).all(kind, ...parameters, limit) as unknown as { id: string }[];
      return rows.flatMap(row => {
        const record = view.get(kind, row.id)!;
        if (["claim", "note"].includes(kind) && !publicSourceStatus(access, publicReference(access, kind as "claim" | "note", row.id), record.data).current) return [];
        const size = Buffer.byteLength(JSON.stringify(record.data));
        if (records >= 128 || bytes + size > 65536) { coverageTruncated = true; return []; }
        records++; bytes += size; return [record.data];
      });
    };
    const blockers = head.suspensionReason ? recent("blocker", 4, "AND json_extract(data,'$.reason')=?", [head.suspensionReason]) : [];
    const routes = recent("route", 16, "AND status IN ('active','ready','cooling','blocked')"), tasks = recent("task", 16), claims = recent("claim", 8), notes = recent("note", 4), branches = recent("branch", 16);
    const coverage = view.get<SemanticCoverage>("scope_status", SEMANTIC_COVERAGE_ID)?.data, remainingObligations: string[] = [];
    if (head.lifecycle !== "completed" || pending) {
      for (const leaf of coverage?.leaves ?? []) {
        const problem = view.get("problem", leaf.problemId)?.data;
        for (const obligation of problem?.goal.obligations ?? []) if (pending || !obligationCovered(access, leaf.problemId, leaf.branchId, obligation)) {
          if (remainingObligations.length < 128) remainingObligations.push(`${leaf.branchId}: ${obligation}`); else coverageTruncated = true;
        }
      }
      if (!coverage || coverage.uncovered || coverage.questions.length) { coverageTruncated = true; if (remainingObligations.length < 128) remainingObligations.push("原目标仍有未展开语义覆盖或输入澄清；见原问题和历史"); }
    }
    return parseResearchRecord("ResearchSnapshot", { ...head, originalProblem, branches, tasks, claims, routes, notes, blockers,
      usage: { global: view.usage("global", head.runId), currentEpoch: head.currentEpochId ? view.usage("epoch", head.currentEpochId) : emptyUsage() },
      history: { count: head.counts.revisions, cursor: null }, remainingObligations, coverageTruncated, validityPending: pending });
  });
}
