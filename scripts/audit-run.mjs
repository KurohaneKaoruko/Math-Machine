import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { RunStore, digest } from "../dist/src/storage/store.js";
import { ArtifactStore } from "../dist/src/storage/artifacts.js";
import { exportStatus } from "../dist/src/storage/exports.js";
import { validateProofGraph } from "../dist/src/verification/graph.js";
import { assertEpistemicState } from "../dist/src/domain/states.js";
const directory = resolve(process.argv[2] ?? "");
const store = new RunStore(directory, true);
try {
  const integrity = store.verify(), state = store.snapshot(), status = exportStatus(store);
  if (!status.current) throw new Error(status.reason);
  const result = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  if (digest(state) !== digest(result) || manifest.stateVersion !== state.stateVersion) throw new Error("Result/manifest/SQLite mismatch");
  new ArtifactStore(directory).verifyAll(manifest.artifacts); validateProofGraph(state); assertEpistemicState(state);
  console.log(JSON.stringify({ ...integrity, runId: state.runId, roles: state.roleSessions.map(s => ({ role: s.role, origin: s.origin })), claims: state.claims.map(c => ({ id: c.id, kind: c.kind, verificationMethod: c.verificationMethod, reviewStatus: c.reviewStatus, validityStatus: c.validityStatus, coverage: c.coverage, evidenceIds: c.evidenceIds })), artifacts: manifest.artifacts.length }, null, 2));
} finally { store.close(); }
