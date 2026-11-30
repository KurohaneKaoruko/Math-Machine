import test from "node:test";
import assert from "node:assert/strict";
import { fork, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectRun } from "../../src/runtime/control-channel.js";
const exec = promisify(execFile);
test("a second CLI process signals the sole active writer; inactive control is locked and never runs a model", { timeout: 10000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-channel-")); const child = fork("tests/fixtures/control-process.mjs", [directory], { silent: true });
  const exited = new Promise<number | null>(r => child.once("exit", r));
  try {
    await new Promise<void>((resolve, reject) => { child.on("message", m => { if (m === "ready") resolve(); }); child.once("error", reject); });
    const result = await exec(process.execPath, ["dist/src/cli/main.js", "inspect", directory, "--control", "pause", "--json"]);
    assert.equal(JSON.parse(result.stdout).queued, true); assert.equal(await exited, 0);
    assert.equal(inspectRun(directory).lifecycle, "paused"); const attempts = inspectRun(directory).attempts.length;
    const inactive = await exec(process.execPath, ["dist/src/cli/main.js", "inspect", directory, "--control", "cancel", "--json"]);
    assert.equal(JSON.parse(inactive.stdout).queued, false); assert.equal(inspectRun(directory).lifecycle, "cancelled"); assert.equal(inspectRun(directory).attempts.length, attempts);
  } finally { if (child.exitCode === null) child.kill("SIGKILL"); }
});
