import { RunStore, digest } from "../storage/store.js";
export function recordProgress(store: RunStore, branchId: string): boolean {
  let stopped = false;
  store.update("route_progress_checked", { branchId }, state => {
    state.routeProgress ??= {};
    const prior = state.routeProgress[branchId] ?? { seenEvidence: [], stagnantRounds: 0, rounds: 0 };
    const keys = [...new Set(state.evidence.filter((e: any) => e.branchId === branchId && e.validityStatus === "current").map((e: any) => digest({ tool: e.tool, version: e.toolVersion, parameters: e.parameters, result: e.result })))];
    const novel = keys.filter(k => !prior.seenEvidence.includes(k));
    const stagnantRounds = novel.length ? 0 : prior.stagnantRounds + 1;
    state.routeProgress[branchId] = { seenEvidence: [...new Set([...prior.seenEvidence, ...keys])], stagnantRounds, rounds: prior.rounds + 1, newEvidence: novel.length };
    if (stagnantRounds >= (state.stagnationLimit ?? 2)) {
      state.branchTermination ??= {}; state.branchTermination[branchId] = "no_new_evidence_stagnation"; stopped = true;
    }
  });
  if (stopped) store.update("route_pruned", { branchId, reason: "no_new_evidence_stagnation" }, () => {});
  return stopped;
}
