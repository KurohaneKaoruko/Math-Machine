import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { runResearchEngine } from "../../src/research/epoch.js";
import { RunControl } from "../../src/runtime/control.js";
import { liveDriver } from "../../src/runtime/provider.js";
import { researchEngineDriver, researchEngineFixture } from "../fixtures/research-engine.js";
import { scriptedResearchDriver } from "../fixtures/research.js";
import { fork } from "node:child_process";
import { exportResearchHistoryPages } from "../../src/research/export-pages.js";
import { readAuthorization } from "../../src/research/authorization.js";

for (const action of ["pause", "cancel"] as const) test(`${action} interrupts a synthetic live transport ignoring abort and retains unknown token/cost reservation without any network`, { timeout: 5000 }, async () => {
  const model = openaiProvider().getModels().find(model => model.api === "openai-responses")!, provider = { mode: "live" as const, provider: "openai" as const, model: model.id, apiKeyEnv: "MM_FIXTURE_KEY", maxOutputTokens: 32, timeoutMs: 2000 };
  const { store, problem } = researchEngineFixture({ allowUnboundedSpend: true }, undefined, { provider }); const control = new RunControl(); let starts = 0;
  try {
    const started = Date.now();
    await runResearchEngine(store, { control, driverFactory: () => {
      const driver = liveDriver(provider, { MM_FIXTURE_KEY: "not-real" });
      driver.streamFn = async (model, _context, options) => { starts++; await options?.onPayload?.({ model: model.id, max_output_tokens: 32, input: [] }, model); setImmediate(() => control.request(action)); return createAssistantMessageEventStream(); }; return driver;
    } });
    assert.ok(Date.now() - started < 2000); assert.equal(store.head().lifecycle, action === "pause" ? "paused" : "cancelled"); assert.equal(starts, 1);
    const attempt = store.list({ kind: "attempt" })[0]!.data; assert.equal(attempt.usageKnown, false); assert.equal(attempt.costUsd, null); assert.equal(attempt.executionStatus, "cancelled");
    const reservation = store.list({ kind: "reservation" }).find(record => record.data.kind === "model")!.data;
    assert.equal(reservation.status, "unknown"); assert.ok(reservation.unknownMetrics.includes("tokens")); assert.ok(reservation.unknownMetrics.includes("costUsd")); assert.equal(store.usage("global", problem.runId).modelRequests, 1); store.audit();
  } finally { store.close(); }
});
test("a control file interrupts Provider cooldown without another probe even when the injected sleep ignores abort", { timeout: 5000 }, async () => {
  const { store } = researchEngineFixture({}, undefined, { retry: { maxAttempts: 1, baseDelayMs: 0 } }); const base = researchEngineDriver(store, 1, false, "control-provider"); let requests = 0;
  try {
    await runResearchEngine(store, { driverFactory: (task, context) => {
      const driver = base(task, context); driver.streamFn = async (model, _context, request) => { requests++; await request?.onResponse?.({ status: 429, headers: { "retry-after": "1200" } }, model); throw new Error("rate limited"); }; return driver;
    }, sleep: () => { writeFileSync(join(store.directory, "control.request.json"), JSON.stringify({ runId: store.head().runId, action: "cancel" })); return new Promise<never>(() => {}); } });
    assert.equal(store.head().lifecycle, "cancelled"); assert.equal(store.head().terminationReason, "user_cancelled"); assert.equal(requests, 1); store.audit();
  } finally { store.close(); }
});
test("pause terminates the real math worker process group and settles the actual tool attempt before returning", { timeout: 5000 }, async () => {
  const { store } = researchEngineFixture(); const control = new RunControl(); let pids: number[] = [];
  store.onCommit = event => { if (event.type === "research_budget_reserved" && (event.payload as any).kind === "math_tool") setImmediate(() => { pids = readFileSync(`/proc/${process.pid}/task/${process.pid}/children`, "utf8").trim().split(/\s+/).filter(Boolean).map(Number); control.request("pause"); }); };
  try {
    await runResearchEngine(store, { control, driverFactory: researchEngineDriver(store, 1) });
    assert.ok(pids.length > 0, "实际 worker 必须已经启动"); for (const pid of pids) assert.throws(() => process.kill(pid, 0), /ESRCH/);
    assert.equal(store.head().lifecycle, "paused"); const worker = store.list({ kind: "attempt" }).find(record => record.data.kind === "math_tool")!.data; assert.equal(worker.executionStatus, "cancelled"); assert.equal(store.list({ kind: "evidence" }).length, 0); store.audit();
  } finally { store.close(); }
});
test("pause at retrieval and checkpoint boundaries stops further work without manufacturing Evidence", { timeout: 5000 }, async () => {
  for (const stage of ["research_read", "research_epoch_progress_cursor"]) {
    const { store } = researchEngineFixture(); const control = new RunControl(); let triggered = false;
    store.onCommit = event => { if (!triggered && (event.type === stage || event.type === "research_budget_reserved" && (event.payload as any).kind === stage)) { triggered = true; setImmediate(() => control.request("pause")); } };
    try {
      const regular = researchEngineDriver(store);
      await runResearchEngine(store, { control, driverFactory: (task, context) => {
        if (stage === "research_read" && task.role === "orchestrator") return scriptedResearchDriver([fauxAssistantMessage([fauxToolCall("research_read", { problemId: task.problemId, branchId: task.branchId, query: { kind: "route", limit: 1 } })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":false}')])], "control-read");
        return regular(task, context);
      } });
      assert.ok(triggered); assert.equal(store.head().lifecycle, "paused"); assert.equal(store.head().mathematicalOutcome, "unresolved");
      if (stage === "research_read") { assert.equal(store.list({ kind: "evidence" }).length, 0); assert.equal(store.list({ kind: "scope_status" }).find(record => record.data.category === "research_read")!.data.status, "cancelled"); }
      store.audit();
    } finally { store.close(); }
  }
});
test("an actual SIGINT to a separate research process pauses its ignoring-abort stream within the default finite cleanup boundary", { timeout: 5000 }, async () => {
  const child = fork(new URL("../fixtures/research-sigint.js", import.meta.url), [], { stdio: ["ignore", "pipe", "pipe", "ipc"] }); let stderr = "", result: any;
  child.stderr?.on("data", chunk => { stderr += chunk; });
  try {
    await new Promise<void>((resolve, reject) => {
      child.on("message", (message: any) => { if (message.ready) child.kill("SIGINT"); else result = message; });
      child.on("error", reject); child.on("exit", code => code === 0 ? resolve() : reject(new Error(`${code}: ${stderr}`)));
    });
    assert.equal(result.lifecycle, "paused"); assert.equal(result.requests, 1);
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }
});
test("history export yields between actual bounded pages and cancellation leaves the committed run and original history intact", async () => {
  const { store } = researchEngineFixture(), controller = new AbortController(); let pages = 0;
  try {
    for (let i = 0; i < 6; i++) store.transact("export_control_fixture", {}, tx => tx.put("scope_status", `export-${i}`, { runId: tx.head.runId, i }, 0));
    const version = store.head().stateVersion, count = store.history({ limit: 50 }).records.length;
    assert.equal(store.readView(view => readAuthorization({ head: view.head(), get: view.get }).policy.cleanupTimeoutMs), 10000);
    await assert.rejects(exportResearchHistoryPages(store, page => {
      store.writeFile(`history-control/page-${pages++}.json`, JSON.stringify(page)); setImmediate(() => controller.abort(new Error("cancel_export_fixture")));
    }, { limit: 2, signal: controller.signal }), /abort|cancel_export_fixture/i);
    assert.equal(pages, 1); assert.equal(store.head().stateVersion, version); assert.equal(store.history({ limit: 50 }).records.length, count); store.audit();
  } finally { store.close(); }
});
