import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

const problem = JSON.parse(readFileSync(join(process.cwd(), "examples/new-harness/equation.json"), "utf8"));

test("math-machine web starts a local Mock service and supports health, create, inspect, pause", { timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-web-cli-")), dataRoot = join(root, "data");
  const child = spawn(process.execPath, [join(process.cwd(), "dist/src/cli/main.js"), "web", "--host", "127.0.0.1", "--port", "0", "--data-root", dataRoot], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const ready = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`web startup timeout: ${output}`)), 10000);
    child.stdout.on("data", chunk => { output += chunk.toString(); const line = output.split("\n").find(value => value.includes("http://")); if (line) { clearTimeout(timer); resolve(line); } });
    child.once("error", reject);
  });
  try {
    const line = await ready, match = line.match(/http:\/\/([^:]+):(\d+)/);
    assert.ok(match);
    const base = `http://${match[1]}:${match[2]}`;
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    const createdResponse = await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem }) });
    assert.equal(createdResponse.status, 202);
    const created = await createdResponse.json(), runId = created.runId;
    const inspect = await fetch(`${base}/api/runs/${runId}`);
    assert.equal(inspect.status, 200);
    const snapshot = (await inspect.json()).snapshot;
    const control = await fetch(`${base}/api/runs/${runId}/control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pause" }) });
    assert.ok([202, 409].includes(control.status));
    for (let i = 0; i < 200; i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
      const current = await fetch(`${base}/api/runs/${runId}`), value = (await current.json()).snapshot;
      if (["paused", "completed", "cancelled", "failed"].includes(value.lifecycle)) { assert.ok(value.stateVersion >= snapshot.stateVersion); break; }
    }
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>(resolve => child.once("exit", () => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
