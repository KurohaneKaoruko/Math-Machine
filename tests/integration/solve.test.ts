import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { RunStore } from "../../src/storage/store.js";
import { ArtifactStore } from "../../src/storage/artifacts.js";
import { exportStatus } from "../../src/storage/exports.js";

import { equation } from "../fixtures/problems.js";
test("solve API connects real Pi roles, actual worker, independent gate, SQLite and coherent reports", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-solve-"));
  const state = await solve({ directory, problem: equation, driverFactory: demoDriverFactory });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, "established");
  assert.equal(new Set(state.roleSessions.map((s: any) => s.instanceId)).size, 4);
  assert.ok(state.roleSessions.every((s: any) => s.origin === "mock"));
  for (const task of state.tasks) assert.equal(task.executionStatus, "succeeded");
  const claim = state.claims[0]; assert.equal(claim.kind, "established"); assert.equal(claim.verificationMethod, "exact-check");
  assert.ok(claim.evidenceIds.length >= 2); assert.equal(claim.reviewIds.length, 2);
  const store = new RunStore(directory, true); store.verify();
  new ArtifactStore(directory).verifyAll(state.artifacts); assert.equal(exportStatus(store).current, true); store.close();
  const report = readFileSync(join(directory, "report.md"), "utf8");
  assert.match(report, /Mock/); assert.match(report, /原问题/); assert.match(report, /全部解|全部实根/);
});
