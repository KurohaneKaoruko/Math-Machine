import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkLean, discoverLeanEnvironment } from "../../src/research/lean.js";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mm-lean-")), bin = join(root, "lean"), file = join(root, "Main.lean");
  writeFileSync(file, "theorem demo : 1 = 1 := by rfl\n");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 'Lean version fixture-1'; exit 0; fi\nif [ "$1" = "Main.lean" ]; then echo 'Main.lean:1:1: no errors'; exit 0; fi\nexit 2\n`); chmodSync(bin, 0o700);
  return { root, bin, file };
}

const base = (root: string, executable: string) => ({ projectRoot: root, executable, projectVersion: "fixture-1", toolVersion: "fixture-1", command: "lean-file" as const, entryFile: "Main.lean", timeoutMs: 1000, maxOutputBytes: 4096 });

test("Lean environment discovery and fixture checks expose pass/fail and persist current input", async () => {
  const { root, bin } = fixture(), store = new WorkbenchStore(join(root, "data")), workspace = store.createWorkspace({ title: "Lean", goal: "校验" });
  try {
    const environment = await discoverLeanEnvironment(base(root, bin)); assert.equal(environment.status, "available");
    const passed = await checkLean(base(root, bin), { store, workspaceId: workspace.id }); assert.equal(passed.status, "passed"); assert.equal(store.listLeanVerifications(workspace.id).length, 1);
    writeFileSync(join(root, "Main.lean"), "theorem demo : 1 = 2 := by rfl\n");
    const failed = await checkLean({ ...base(root, bin), projectVersion: "fixture-2" }, { store, workspaceId: workspace.id }); assert.equal(failed.status, "passed"); assert.equal(store.listLeanVerifications(workspace.id).some(item => item.validity === "stale"), true);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("Lean missing or invalid projects return unavailable/rejected without claiming proof", async () => {
  const missing = await discoverLeanEnvironment({ ...base(join(tmpdir(), "does-not-exist"), "lean") }); assert.notEqual(missing.status, "available");
  const root = mkdtempSync(join(tmpdir(), "mm-lean-invalid-")); mkdirSync(join(root, "outside"));
  try {
    const result = await checkLean({ ...base(root, "lean"), entryFile: "../outside/Proof.lean" }); assert.equal(result.status, "rejected"); assert.notEqual(result.status, "passed");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Lean runner returns diagnostics and terminates a timed-out process group", async () => {
  const { root, bin } = fixture();
  try {
    writeFileSync(bin, "#!/bin/sh\necho 'Main.lean:1:5: error: type mismatch at /root/private/Proof.lean apiKey=fixture-api-secret' >&2\nexit 1\n"); chmodSync(bin, 0o700);
    const failed = await checkLean(base(root, bin)); assert.equal(failed.status, "failed"); assert.equal(failed.diagnostics[0]!.severity, "error"); assert.equal(failed.diagnostics[0]!.line, 1); assert.doesNotMatch(JSON.stringify(failed), /fixture-api-secret|\/root\/private\/Proof\.lean/);
    writeFileSync(bin, "#!/bin/sh\nsleep 5\n"); chmodSync(bin, 0o700);
    const timedOut = await checkLean({ ...base(root, bin), timeoutMs: 100 }); assert.equal(timedOut.status, "timed_out");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Lean tool configuration rejects symlinked roots and arbitrary executable names", async () => {
  const { root, bin } = fixture(), link = join(root, "linked-root"); symlinkSync(root, link);
  try {
    const rejectedRoot = await discoverLeanEnvironment({ ...base(link, bin) }); assert.equal(rejectedRoot.status, "rejected");
    const rejectedExecutable = await discoverLeanEnvironment({ ...base(root, join(root, "model-generated.sh")) }); assert.equal(rejectedExecutable.status, "rejected");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
