import { runFormat } from "../storage/format.js";
import { inspectRun, inspectEvents as boundedEvents, requestControl as boundedControl } from "../runtime/control-channel.js";
import { rebuildRunExports, exportStatus } from "../storage/exports.js";
import { ResearchStore, type ResearchHistoryQuery } from "../storage/research-store.js";
import { inspectResearch, readResearchHistory, auditResearch, rebuildResearchExports } from "../research/inspection.js";
import { requestResearchControlAtDirectory } from "../research/control-channel.js";
import { RunStore } from "../storage/store.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { validateProofGraph } from "../verification/graph.js";
import { assertEpistemicState } from "../domain/states.js";
export const inspect = (directory: string) => runFormat(directory) === 2 ? inspectResearch(directory) : inspectRun(directory);
export const requestControl = (directory: string, action: "pause" | "cancel") => runFormat(directory) === 2 ? requestResearchControlAtDirectory(directory, action) : boundedControl(directory, action);
export const rebuildExports = (directory: string) => runFormat(directory) === 2 ? rebuildResearchExports(directory) : rebuildRunExports(directory);
export function readHistory(directory: string, query: ResearchHistoryQuery = {}) {
  if (runFormat(directory) !== 2) throw new Error("readHistory requires schema 2; schema 1 uses its bounded snapshot/events, no implicit migration");
  return readResearchHistory(directory, query);
}
export function inspectEvents(directory: string, options: { after?: number; limit?: number } = {}) {
  if (runFormat(directory) === 1) return boundedEvents(directory);
  const store = new ResearchStore(directory, { readOnly: true }); try { return store.commits(options.after, options.limit); } finally { store.close(); }
}
export function readConfiguration(directory: string) {
  if (runFormat(directory) === 1) return inspectRun(directory).config;
  const store = new ResearchStore(directory, { readOnly: true }); try { return store.get("configuration", "configuration")?.data.config; } finally { store.close(); }
}
export { auditResearch };
export async function audit(directory: string, options: { signal?: AbortSignal; exports?: boolean } = {}) {
  if (runFormat(directory) === 2) return auditResearch(directory, options);
  options.signal?.throwIfAborted(); const store = new RunStore(directory, true);
  try { const integrity = store.verify(), snapshot = store.snapshot(); new ArtifactStore(directory).verifyAll(snapshot.artifacts ?? []); validateProofGraph(snapshot); assertEpistemicState(snapshot); if (options.exports && !exportStatus(store).current) throw new Error("schema 1 exports are stale or damaged"); return { schemaVersion: 1 as const, runId: snapshot.runId, stateVersion: snapshot.stateVersion, audit: integrity }; } finally { store.close(); }
}
