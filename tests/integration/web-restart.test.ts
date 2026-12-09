import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWebServer } from "../../src/web/server.js";

const problem = JSON.parse(readFileSync(join(process.cwd(), "examples/new-harness/equation.json"), "utf8"));
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("web restart discovers paused runs without automatic resume", { timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-web-restart-")), dataRoot = join(root, "data");
  try {
    const first = createWebServer({ host: "127.0.0.1", port: 0, dataRoot }), address = await first.listen(), base = `http://${address.host}:${address.port}`;
    const created = await (await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem }) })).json(), runId = created.runId;
    await fetch(`${base}/api/runs/${runId}/control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pause" }) });
    let snapshot = created.snapshot;
    for (let i = 0; i < 250 && snapshot.lifecycle !== "paused"; i++) { await wait(20); snapshot = (await (await fetch(`${base}/api/runs/${runId}`)).json()).snapshot; }
    assert.equal(snapshot.lifecycle, "paused"); const version = snapshot.stateVersion;
    await first.close();

    const second = createWebServer({ host: "127.0.0.1", port: 0, dataRoot }), secondAddress = await second.listen(), secondBase = `http://${secondAddress.host}:${secondAddress.port}`;
    try {
      const listed = await (await fetch(`${secondBase}/api/runs`)).json();
      assert.equal(listed.runs.filter((run: any) => run.runId === runId).length, 1);
      const observed = await (await fetch(`${secondBase}/api/runs/${runId}`)).json(); assert.equal(observed.active, false); assert.equal(observed.snapshot.lifecycle, "paused"); assert.equal(observed.snapshot.stateVersion, version);
      const resumed = await fetch(`${secondBase}/api/runs/${runId}/resume`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); assert.equal(resumed.status, 202);
      for (let i = 0; i < 500; i++) { await wait(20); snapshot = (await (await fetch(`${secondBase}/api/runs/${runId}`)).json()).snapshot; if (["completed", "failed", "cancelled"].includes(snapshot.lifecycle)) break; }
      assert.equal(snapshot.runId, runId); assert.equal(snapshot.lifecycle, "completed");
    } finally { await second.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
