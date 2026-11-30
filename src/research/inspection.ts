import { ResearchStore, type ResearchHistoryQuery } from "../storage/research-store.js";
import { RunLock } from "../storage/lock.js";
import { digest } from "../storage/store.js";
import { researchSnapshot } from "./snapshot.js";
import { exportResearch, readResearchManifest, readResearchExport, researchExportStatus, type ResearchIndexPage } from "./exports.js";
import { validateResearchRecovery } from "./recovery.js";
import { researchBoundary } from "./boundary.js";

export function inspectResearch(directory: string) {
  const store = new ResearchStore(directory, { readOnly: true });
  try { const snapshot = researchSnapshot(store), exportStatus = researchExportStatus(store); return { ...snapshot, exportStatus: exportStatus.current && exportStatus.stateVersion !== snapshot.stateVersion ? { ...exportStatus, current: false, reason: "state_advanced_during_export_check" } : exportStatus }; } finally { store.close(); }
}
export function readResearchHistory(directory: string, query: ResearchHistoryQuery = {}) {
  const store = new ResearchStore(directory, { readOnly: true }); try { return store.history(query); } finally { store.close(); }
}
/** 按链式索引逐页核对数据库原始承诺；不将分片／报告当作新证据。 */
export async function auditResearchExports(store: ResearchStore, options: { signal?: AbortSignal } = {}) {
  const manifest = readResearchManifest(store); if (!manifest) throw new Error("Research exports are missing; explicitly rebuild from the authoritative database");
  const snapshots = manifest.exports.filter(ref => ref.path.endsWith(".json")).map(ref => JSON.parse(readResearchExport(store.directory, ref).toString()));
  const snapshot = snapshots[0]; if (snapshots.length !== 2 || snapshots.some(value => digest(value) !== digest(snapshot)) || snapshot.stateVersion !== manifest.stateVersion || snapshot.lastCommitHash !== manifest.lastCommitHash) throw new Error("Research export snapshot/version mismatch");
  const head = Object.fromEntries(Object.keys(store.head()).map(key => [key, snapshot[key]]));
  if (digest({ ...head, lastCommitHash: "0".repeat(64) }) !== store.commits(manifest.stateVersion - 1, 1)[0]?.headHash || snapshot.counts.revisions !== manifest.history.records || manifest.events.records !== manifest.stateVersion) throw new Error("Research export head/count commitment mismatch");
  for (const ref of manifest.exports) readResearchExport(store.directory, ref);
  for (const kind of ["history", "events"] as const) {
    const chain = manifest[kind]; let ref = chain.tip, ordinal = chain.pages, count = 0, upper: (string | number)[] | null = null;
    const key = (row: any): (string | number)[] => kind === "events" ? [row.sequence] : [row.sequence, row.kind, row.id, row.revision];
    const compare = (left: (string | number)[], right: (string | number)[]) => { for (let i = 0; i < left.length; i++) { if (left[i]! < right[i]!) return -1; if (left[i]! > right[i]!) return 1; } return 0; };
    while (ref) {
      await researchBoundary(options.signal);
      const index: ResearchIndexPage = JSON.parse(readResearchExport(store.directory, ref).toString()), page = JSON.parse(readResearchExport(store.directory, index.page).toString());
      if (index.schemaVersion !== 2 || index.runId !== manifest.runId || index.kind !== kind || index.ordinal !== ordinal-- || page.runId !== manifest.runId || page.schemaVersion !== 2 || page.stateVersion > manifest.stateVersion || !Array.isArray(page.records) || !page.records.length || page.records.length > 128 || page.records.length !== index.records) throw new Error("Research export page index/schema mismatch");
      let previous: (string | number)[] | null = null;
      for (const row of page.records) {
        const position = key(row);
        if (row.sequence > manifest.stateVersion || previous !== null && compare(position, previous) <= 0 || upper !== null && compare(position, upper) >= 0) throw new Error("Research export page ordering mismatch");
        const saved = kind === "history" ? store.version(row.kind, row.id, row.revision) : store.commits(row.sequence - 1, 1)[0];
        if (!saved || digest(saved) !== digest(row)) throw new Error("Research export page differs from database commitment"); previous = position; count++;
      }
      upper = key(page.records[0]); ref = index.previous;
    }
    if (ordinal !== 0 || count !== chain.records) throw new Error("Research export page chain/count mismatch");
  }
  return { schemaVersion: 2 as const, runId: manifest.runId, stateVersion: manifest.stateVersion, historyRecords: manifest.history.records, events: manifest.events.records, current: manifest.stateVersion === store.head().stateVersion };
}
export async function auditResearch(directory: string, options: { signal?: AbortSignal; exports?: boolean } = {}) {
  const store = new ResearchStore(directory, { readOnly: true });
  try { const audit = validateResearchRecovery(store, { ...options, allowTerminal: true }); return { schemaVersion: 2 as const, runId: audit.head.runId, stateVersion: audit.head.stateVersion, audit: audit.audit, authorization: audit.authorizations, ...(options.exports ? { exports: await auditResearchExports(store, options) } : {}) }; } finally { store.close(); }
}
export async function rebuildResearchExports(directory: string, options: { signal?: AbortSignal } = {}) {
  const lock = new RunLock(directory); let writer: ResearchStore | undefined;
  try {
    const inspect = new ResearchStore(directory, { readOnly: true }); let policy;
    try { policy = validateResearchRecovery(inspect, { ...options, allowTerminal: true }).policy; } finally { inspect.close(); }
    writer = new ResearchStore(directory, { storage: policy.storage });
    return await exportResearch(writer, { ...options, rebuild: true });
  } finally { writer?.close(); lock.release(); }
}
