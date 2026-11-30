import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, resume, demoDriverFactory } from "../../src/api/index.js";
import { RunStore } from "../../src/storage/store.js";
import { RunLock } from "../../src/storage/lock.js";
import { ArtifactStore } from "../../src/storage/artifacts.js";
import { equation } from "../fixtures/problems.js";
test("recovery rejects incompatible tools/configuration, corrupt artifacts and active writers before mutating state", async () => {
  for (const fault of ["tool", "configuration", "artifact", "lock"]) {
    const directory = mkdtempSync(join(tmpdir(), "mm-recovery-validation-"));
    await solve({ directory, problem: { ...equation, variables: { x: { kind: "unspecified" } } }, driverFactory: demoDriverFactory });
    const store = new RunStore(directory); let lock: RunLock | undefined;
    try {
      if (fault === "tool") store.update("test_fault", {}, s => { s.toolVersions.math_calculate = "unknown-version"; });
      if (fault === "configuration") store.update("test_fault", {}, s => { s.budget.global.modelRequests++; });
      if (fault === "artifact") { const ref = new ArtifactStore(directory).put({ actual: true }); store.update("test_fault", {}, s => s.artifacts.push(ref)); unlinkSync(join(directory, ref.path)); }
      if (fault === "lock") lock = new RunLock(directory);
      const before = store.snapshot().stateVersion;
      await assert.rejects(resume({ directory, driverFactory: demoDriverFactory, answers: { domains: { x: { kind: "real" } } } }), fault === "tool" ? /tool versions/ : fault === "configuration" ? /Configuration digest/ : fault === "lock" ? /active writer/ : /ENOENT|Missing|missing/);
      assert.equal(store.snapshot().stateVersion, before);
    } finally { lock?.release(); store.close(); }
  }
});
