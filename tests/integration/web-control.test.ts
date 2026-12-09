import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWebServer } from "../../src/web/server.js";

const problem = JSON.parse(readFileSync(join(process.cwd(), "examples/new-harness/equation.json"), "utf8"));

async function readSseChunk(base: string, path: string) {
  const controller = new AbortController();
  const response = await fetch(`${base}${path}`, { signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const first = await reader.read();
  const text = new TextDecoder().decode(first.value);
  controller.abort();
  await reader.cancel().catch(() => {});
  return text;
}

async function getSnapshot(base: string, runId: string) {
  const response = await fetch(`${base}/api/runs/${runId}`);
  assert.equal(response.status, 200);
  return (await response.json()).snapshot;
}

test("web controls use committed events, explicit resume, and grant version checks", { timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-web-control-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data") });
  try {
    const address = await server.listen(), base = `http://${address.host}:${address.port}`;
    const createdResponse = await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem }) });
    assert.equal(createdResponse.status, 202);
    const created = await createdResponse.json(), runId = created.runId;
    const firstEvents = await readSseChunk(base, `/api/runs/${runId}/events?after=0`);
    assert.match(firstEvents, /event: (commit|snapshot)/);

    const pausedResponse = await fetch(`${base}/api/runs/${runId}/control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pause" }) });
    assert.ok([202, 409].includes(pausedResponse.status));
    let snapshot = await getSnapshot(base, runId);
    for (let i = 0; i < 200 && snapshot.lifecycle !== "paused"; i++) { await new Promise(resolve => setTimeout(resolve, 20)); snapshot = await getSnapshot(base, runId); }
    assert.equal(snapshot.lifecycle, "paused");

    const replay = await readSseChunk(base, `/api/runs/${runId}/events?after=0`);
    assert.match(replay, /event: commit/);
    const invalidGrant = { schemaVersion: 1, grantId: "wrong-version", runId, expectedVersion: 999, activeTimeLimitMs: 120000 };
    const grantResponse = await fetch(`${base}/api/runs/${runId}/resource-grant`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resourceGrant: invalidGrant }) });
    assert.equal(grantResponse.status, 409);
    assert.equal((await getSnapshot(base, runId)).stateVersion, snapshot.stateVersion);

    const resumed = await fetch(`${base}/api/runs/${runId}/resume`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(resumed.status, 202);
    for (let i = 0; i < 400; i++) { await new Promise(resolve => setTimeout(resolve, 20)); snapshot = await getSnapshot(base, runId); if (["completed", "failed", "cancelled"].includes(snapshot.lifecycle)) break; }
    assert.equal(snapshot.lifecycle, "completed");
    const terminalControl = await fetch(`${base}/api/runs/${runId}/control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pause" }) });
    assert.equal(terminalControl.status, 409);
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});
