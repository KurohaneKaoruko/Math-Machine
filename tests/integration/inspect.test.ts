import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { solve, inspect, inspectEvents, requestControl, demoDriverFactory } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
import { RunStore } from "../../src/storage/store.js";
function hashes(directory: string): unknown {
  return Object.fromEntries(readdirSync(directory, { withFileTypes: true }).map(e => [e.name, e.isDirectory() ? hashes(join(directory, e.name)) : createHash("sha256").update(readFileSync(join(directory, e.name))).digest("hex")]));
}
test("default API/CLI inspect is byte-for-byte read-only and cannot schedule work; control is explicit", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-read-only-"));
  const state = await solve({ directory, problem: { ...equation, variables: { x: { kind: "unspecified" } } }, driverFactory: demoDriverFactory });
  const before = hashes(directory), read = inspect(directory); assert.deepEqual(hashes(directory), before); assert.equal(read.stateVersion, state.stateVersion);
  assert.equal(inspectEvents(directory).length, state.stateVersion); assert.deepEqual(hashes(directory), before);
  const output = JSON.parse(execFileSync(process.execPath, ["dist/src/cli/main.js", "inspect", directory, "--json"], { encoding: "utf8" }));
  assert.equal(output.lifecycle, "awaiting_input"); assert.equal(output.attempts.length, 0); assert.deepEqual(hashes(directory), before);
  requestControl(directory, "cancel"); const cancelled = inspect(directory); assert.ok(cancelled.schemaVersion === 1); assert.equal(cancelled.lifecycle, "cancelled"); assert.equal(cancelled.attempts.length, 0); assert.notDeepEqual(hashes(directory), before);
});
test("read-only copies include the active writer's committed WAL without modifying its auxiliary files", () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-active-read-")), writer = new RunStore(directory);
  try {
    writer.initialize({ lifecycle: "running", value: 1 }); writer.update("latest", {}, s => { s.value = 2; });
    const before = hashes(directory), snapshot = inspect(directory); assert.ok(snapshot.schemaVersion === 1); assert.equal(snapshot.value, 2); assert.deepEqual(hashes(directory), before);
  } finally { writer.close(); }
});
