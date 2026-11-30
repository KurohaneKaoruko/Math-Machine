import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { RunStore, digest } from "../dist/src/storage/store.js";
import { ArtifactStore } from "../dist/src/storage/artifacts.js";
import { exportStatus } from "../dist/src/storage/exports.js";
import { validateProofGraph } from "../dist/src/verification/graph.js";
import { assertEpistemicState } from "../dist/src/domain/states.js";
import { runFormat } from "../dist/src/storage/format.js";
import { auditResearch } from "../dist/src/research/inspection.js";
import { ResearchStore } from "../dist/src/storage/research-store.js";
const directory = resolve(process.argv[2] ?? "");
if (runFormat(directory) === 2) {
  const audit = await auditResearch(directory, { exports: true });
  if (!audit.exports.current) throw new Error("export_version_behind_committed_state");
  const research = new ResearchStore(directory, { readOnly: true });
  try {
    const rows = research.db.prepare("SELECT json_extract(data,'$.origin') AS origin,COUNT(*) AS attempts FROM records WHERE kind='attempt' GROUP BY json_extract(data,'$.origin')").all();
    console.log(JSON.stringify({ ...audit, evidenceOrigin: rows, note: "完整历史／导出审计；来源不代表模型研究质量，未知预留不按零结算" }, null, 2));
  } finally { research.close(); }
} else {
const store = new RunStore(directory, true);
try {
  const integrity = store.verify(), state = store.snapshot(), status = exportStatus(store);
  if (!status.current) throw new Error(status.reason);
  const result = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  if (digest(state) !== digest(result) || manifest.stateVersion !== state.stateVersion) throw new Error("Result/manifest/SQLite mismatch");
  new ArtifactStore(directory).verifyAll(manifest.artifacts); validateProofGraph(state); assertEpistemicState(state);
  console.log(JSON.stringify({ schemaVersion: 1, ...integrity, runId: state.runId, roles: state.roleSessions.map(s => ({ role: s.role, origin: s.origin })), claims: state.claims.map(c => ({ id: c.id, kind: c.kind, verificationMethod: c.verificationMethod, reviewStatus: c.reviewStatus, validityStatus: c.validityStatus, coverage: c.coverage, evidenceIds: c.evidenceIds })), artifacts: manifest.artifacts.length }, null, 2));
} finally { store.close(); }
}
