import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWebServer } from "../../src/web/server.js";

test("web API exposes validated research plan lifecycle with version conflicts", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-plan-web-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data") });
  try {
    const address = await server.listen(), base = `http://${address.host}:${address.port}`, json = (path: string, options?: RequestInit) => fetch(`${base}${path}`, { headers: { "content-type": "application/json" }, ...options });
    const workspace = await (await json("/api/workspaces", { method: "POST", body: JSON.stringify({ title: "计划工作区", goal: "验证计划" }) })).json();
    const createdResponse = await json(`/api/workspaces/${workspace.id}/plans`, { method: "POST", body: JSON.stringify({ goal: "研究素数", subproblems: [{ id: "definition", goal: "整理定义", successCriteria: ["定义明确"] }], successCriteria: ["形成方向"], unknowns: ["是否有边界"] }) });
    assert.equal(createdResponse.status, 201); const created = await createdResponse.json(); assert.equal(created.status, "draft");
    const edited = await (await json(`/api/plans/${created.id}`, { method: "PATCH", body: JSON.stringify({ expectedVersion: 1, unknowns: ["新的未知项"] }) })).json(); assert.equal(edited.version, 2);
    const conflict = await json(`/api/plans/${created.id}/approve`, { method: "POST", body: JSON.stringify({ expectedVersion: 1 }) }); assert.equal(conflict.status, 409);
    const approved = await (await json(`/api/plans/${created.id}/approve`, { method: "POST", body: JSON.stringify({ expectedVersion: 2 }) })).json(); assert.equal(approved.status, "approved");
    const listed = await (await json(`/api/workspaces/${workspace.id}/plans`)).json(); assert.equal(listed.plans.length, 1);
    const problem = JSON.parse(readFileSync(join(process.cwd(), "examples/new-harness/equation.json"), "utf8"));
    const run = await (await json("/api/runs", { method: "POST", body: JSON.stringify({ problem }) })).json();
    let snapshot = run.snapshot;
    for (let attempt = 0; attempt < 300 && ["running", "awaiting_input", "awaiting_resource", "awaiting_capability"].includes(snapshot.lifecycle); attempt++) { await new Promise(resolve => setTimeout(resolve, 10)); snapshot = (await (await json(`/api/runs/${run.runId}`)).json()).snapshot; }
    const linked = await (await json(`/api/plans/${created.id}/link-run`, { method: "POST", body: JSON.stringify({ runId: run.runId }) })).json(); assert.equal(linked.runId, run.runId);
    const inspected = await (await json(`/api/plans/${created.id}/run`)).json(); assert.equal(inspected.runId, run.runId);
    const audited = await (await json(`/api/plans/${created.id}/run-audit`)).json(); assert.equal(audited.schemaVersion, 2);
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});
