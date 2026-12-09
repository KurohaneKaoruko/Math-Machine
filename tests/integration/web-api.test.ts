import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startSolve, demoDriverFactory } from "../../src/api/index.js";
import { createWebServer } from "../../src/web/server.js";

const problem = JSON.parse(readFileSync(join(process.cwd(), "examples/new-harness/equation.json"), "utf8"));

async function jsonFetch(base: string, path: string, init?: RequestInit) {
  const response = await fetch(`${base}${path}`, init), value = await response.json();
  assert.ok(response.status < 500, `${path}: ${JSON.stringify(value)}`);
  return { response, value };
}

test("web API creates Mock continuous research and reads schema 1/2 through public boundaries", { timeout: 60000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-web-api-")), dataRoot = join(root, "data");
  try {
    const bounded = await startSolve({ directory: join(dataRoot, "run-bounded"), problem, driverFactory: demoDriverFactory }).result;
    assert.equal(bounded.schemaVersion, 1);

    const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot });
    const address = await server.listen(), base = `http://${address.host}:${address.port}`;
    try {
      assert.equal((await fetch(`${base}/healthz`)).status, 200);
      const listed = await jsonFetch(base, "/api/runs");
      assert.ok(listed.value.runs.some((run: any) => run.runId === "run-bounded"));
      const detail = await jsonFetch(base, "/api/runs/run-bounded");
      assert.equal(detail.value.snapshot.schemaVersion, 1);
      const history = await jsonFetch(base, "/api/runs/run-bounded/history?limit=1");
      assert.equal(history.value.schemaVersion, 1);
      assert.equal(history.value.records.length, 1);
      assert.ok((await jsonFetch(base, "/api/runs/run-bounded/report")).value.report.includes("数学运行报告"));
      assert.equal((await jsonFetch(base, "/api/runs/run-bounded/audit")).value.schemaVersion, 1);

      const created = await jsonFetch(base, "/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem }) });
      assert.equal(created.response.status, 202);
      assert.equal(created.value.snapshot.schemaVersion, 2);
      const runId = created.value.runId;
      let final: any = created.value.snapshot;
      for (let i = 0; i < 300 && !["completed", "cancelled", "failed", "paused"].includes(final.lifecycle); i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        final = (await jsonFetch(base, `/api/runs/${runId}`)).value.snapshot;
      }
      assert.equal(final.schemaVersion, 2);
      assert.equal(final.lifecycle, "completed");
      assert.equal((await jsonFetch(base, `/api/runs/${runId}/history?limit=2`)).value.schemaVersion, 2);
      assert.ok((await jsonFetch(base, `/api/runs/${runId}/report`)).value.report.includes("持续数学研究报告"));
      assert.equal((await jsonFetch(base, `/api/runs/${runId}/audit`)).value.schemaVersion, 2);
    } finally { await server.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
