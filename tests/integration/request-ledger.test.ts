import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { solve, liveDriver } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
import { demoDriverFactory } from "../../src/agents/mock.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { defaultBudget } from "../../src/runtime/budget.js";
test("an actual loopback HTTP failure is one model intent/reservation without hidden SDK retry", async () => {
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "loopback invalid credentials", type: "invalid_request_error" } })); });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try {
    const port = (server.address() as any).port;
    const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-http-ledger-")), problem: equation, driverFactory: () => liveDriver({ provider: "openai", model: openaiProvider().getModels()[0]!.id, apiKeyEnv: "MM_LOOPBACK_KEY", maxOutputTokens: 32, timeoutMs: 2000 }, { MM_LOOPBACK_KEY: "test-only" }, { fetch: (_url, init) => fetch(`http://127.0.0.1:${port}/responses`, init) }) });
    assert.equal(state.lifecycle, "failed"); assert.equal(requests, 1); assert.equal(state.attempts.length, 1);
    assert.equal(state.attempts[0].kind, "model"); assert.equal(state.attempts[0].parameters.maxRetries, 0);
    assert.equal(state.ledger.reservations.filter((r: any) => r.kind === "model").length, 1);
    assert.equal(state.attempts[0].costUsd, null);
    const reservation = state.ledger.reservations.find((r: any) => r.kind === "model"); assert.equal(reservation.status, "unknown"); assert.ok(reservation.charged.tokens > 0);
  } finally { await new Promise<void>(r => server.close(() => r())); }
});
test("Planner, both reviewers and an additional structured-output repair all consume the same model ledger", async () => {
  const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-all-model-ledger-")), problem: equation, driverFactory: (task, context) => task.role !== "solver" ? demoDriverFactory(task, context) : scriptedDriver([
    fauxAssistantMessage([fauxToolCall("submit_candidate", { statement: "两个精确根", derivation: [], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [{ kind: "integer", value: "-1" }, { kind: "integer", value: "1" }] })], { stopReason: "toolUse" }), fauxAssistantMessage("{"), fauxAssistantMessage('{"submitted":true}')
  ], "repair-ledger") });
  assert.equal(state.lifecycle, "completed", state.error);
  const attempts = state.attempts.filter((a: any) => a.kind === "model"); assert.equal(attempts.length, 9);
  assert.equal(state.ledger.reservations.filter((r: any) => r.kind === "model").length, attempts.length);
  for (const role of ["orchestrator", "solver", "skeptic", "verifier"]) assert.ok(attempts.some((a: any) => state.tasks.find((t: any) => t.id === a.taskId).role === role));
});
test("hard cost without complete attested rates rejects before any HTTP request", async () => {
  let requests = 0; const budget = defaultBudget(); budget.global.costUsd = 1;
  const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-no-pricing-")), problem: equation, budget, driverFactory: () => liveDriver({ provider: "openai", model: openaiProvider().getModels()[0]!.id, apiKeyEnv: "MM_TEST_KEY", maxOutputTokens: 32, timeoutMs: 2000 }, { MM_TEST_KEY: "test-only" }, { fetch: async () => { requests++; throw new Error("must not dispatch"); } }) });
  assert.equal(state.lifecycle, "failed"); assert.equal(requests, 0); assert.equal(state.attempts.length, 0);
});
test("persistent loopback 429 has separately charged attempts and stops at retry or total request budget", async () => {
  for (const limit of [1, 10]) {
    let requests = 0; const budget = defaultBudget(); budget.global.modelRequests = limit;
    const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-429-")), problem: equation, budget, retry: { maxAttempts: 2, baseDelayMs: 1 }, driverFactory: () => liveDriver({ provider: "openai", model: openaiProvider().getModels()[0]!.id, apiKeyEnv: "MM_TEST_KEY", maxOutputTokens: 32, timeoutMs: 2000 }, { MM_TEST_KEY: "test-only" }, { fetch: async () => { requests++; return new Response(JSON.stringify({ error: { message: "rate limited", type: "rate_limit_error" } }), { status: 429, headers: { "content-type": "application/json" } }); } }) });
    assert.equal(requests, Math.min(limit, 2)); assert.equal(state.attempts.length, requests);
    assert.ok(state.ledger.reservations.filter((r: any) => r.kind === "model").every((r: any) => r.status === "unknown"));
    assert.equal(state.terminationReason, limit === 1 ? "budget_exhausted" : "execution_failure");
  }
});
