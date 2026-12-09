import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWebServer } from "../../src/web/server.js";

test("HTTP-driven console flow exposes progress, obligations, history, report, audit, and SSE", { timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-web-ui-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data") });
  try {
    const address = await server.listen(), base = `http://${address.host}:${address.port}`;
    const page = await fetch(`${base}/`), html = await page.text();
    assert.equal(page.status, 200); assert.match(html, /chat\.js/); assert.doesNotMatch(html, /app\.js|Problem JSON|研究运行与审计工具/);
    const script = await (await fetch(`${base}/app.js`)).text();
    for (const marker of ["remainingObligations", "coverageTruncated", "validityPending", "resource-grant", "审计", "报告", "历史"]) assert.match(script, new RegExp(marker));
    const problem = JSON.parse(readFileSync(join(process.cwd(), "examples/new-harness/equation.json"), "utf8"));
    const createdResponse = await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem }) });
    const created = await createdResponse.json(), runId = created.runId;
    let snapshot = created.snapshot;
    for (let i = 0; i < 400 && snapshot.lifecycle === "running"; i++) { await new Promise(resolve => setTimeout(resolve, 20)); snapshot = (await (await fetch(`${base}/api/runs/${runId}`)).json()).snapshot; }
    assert.equal(snapshot.schemaVersion, 2);
    assert.ok("remainingObligations" in snapshot);
    const history = await (await fetch(`${base}/api/runs/${runId}/history?limit=2`)).json(); assert.ok(history.records.length <= 2); assert.equal(history.schemaVersion, 2);
    const report = await (await fetch(`${base}/api/runs/${runId}/report`)).json(); assert.match(report.report, /持续数学研究报告/);
    const audit = await (await fetch(`${base}/api/runs/${runId}/audit`)).json(); assert.equal(audit.schemaVersion, 2);
    const controller = new AbortController(), events = await fetch(`${base}/api/runs/${runId}/events?after=0`, { signal: controller.signal });
    assert.equal(events.status, 200); const reader = events.body!.getReader(), chunk = await reader.read(); assert.match(new TextDecoder().decode(chunk.value), /event: (commit|snapshot)/); controller.abort(); await reader.cancel().catch(() => {});
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});
