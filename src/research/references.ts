import type { PublicReference } from "../domain/research.js";
import type { ResearchTransaction } from "../storage/research-store.js";

export interface PublicScope { runId: string; problemId: string; branchId: string }
export type PublicSourceView = Pick<ResearchTransaction, "head" | "get">;
export function inPublicScope(data: any, kind: PublicReference["kind"], scope: PublicScope) {
  if (!data || data.runId !== scope.runId) return false;
  if (kind === "problem") return data.id === scope.problemId;
  if (kind === "branch") return data.id === scope.branchId && data.problemId === scope.problemId;
  return data.problemId === scope.problemId && data.branchId === scope.branchId;
}
export function publicReference(view: PublicSourceView, kind: PublicReference["kind"], id: string): PublicReference {
  const record = view.get(kind, id); if (!record) throw new Error("Missing public research source");
  return { kind, id, version: record.revision, sha256: record.sha256, validityGeneration: view.head.validityGeneration };
}
export function checkedPublicSource(view: PublicSourceView, ref: PublicReference, scope: PublicScope) {
  const record = view.get(ref.kind, ref.id);
  if (!record || !inPublicScope(record.data, ref.kind, scope) || record.revision !== ref.version || record.sha256 !== ref.sha256 || ref.validityGeneration !== view.head.validityGeneration) throw new Error("Stale or cross-scope public research source/version");
  return record;
}
