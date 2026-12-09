import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { audit, configuredOptions, demoDriverFactory, inspect, parseConfig, readHistory, startResearch, startResume } from "../dist/src/api/index.js";

const args = process.argv.slice(2), smoke = args.includes("--self-test"), enabled = args.includes("--run") || smoke;
if (!enabled) {
  console.log(JSON.stringify({ status: "not_run", reason: "真实墙钟耐久需显式 --run；至少 30 分钟，不属于 npm test", modelRequests: 0, liveRequests: 0 }));
} else {
  try {
    const allowed = new Set(["--run", "--self-test", "--minutes"]);
    for (let i = 0; i < args.length; i++) { if (!allowed.has(args[i])) throw new Error(`Unknown argument: ${args[i]}`); if (args[i] === "--minutes") i++; }
    if (smoke && args.includes("--minutes")) throw new Error("--self-test 只验证短时控制和报告，不能声明长时验收");
    const minutes = args.includes("--minutes") ? Number(args[args.indexOf("--minutes") + 1]) : 30;
    if (!Number.isFinite(minutes) || minutes < 30 || minutes > 1440) throw new Error("--minutes 必须为 30..1440；禁止把短运行标记为墙钟耐久通过");
    const targetMs = smoke ? 4000 : minutes * 60000, sliceMs = smoke ? 1200 : 75000;
    const root = mkdtempSync(join(process.env.TMPDIR || (existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir()), "mm-wallclock-")), directory = join(root, "run"), startedAt = new Date().toISOString(), began = performance.now();
    const config = parseConfig(JSON.parse(readFileSync(new URL("../configs/harness.continuous.mock.json", import.meta.url), "utf8"))); config.retry = { maxAttempts: 1, baseDelayMs: 0 };
    const problem = JSON.parse(readFileSync(new URL("../examples/new-harness/exploration.json", import.meta.url), "utf8"));
    let dispatches = 0, injectedFaults = 0, pauses = 0, resumes = 0, maxRssBytes = process.memoryUsage().rss; const samples = [], eventCounts = {};
    const driverFactory = (task, context) => {
      const driver = demoDriverFactory(task, context), stream = driver.streamFn;
      driver.streamFn = async (model, input, request) => {
        dispatches++;
        if (dispatches === 5 || dispatches % 100 === 0) { injectedFaults++; await request?.onResponse?.({ status: 429, headers: { "retry-after": "1" } }, model); throw new Error("offline_wallclock_injected_rate_limit"); }
        return stream(model, input, request);
      };
      return driver;
    };
    let final, runId, priorUsage = 0;
    do {
      const first = !runId, handle = first ? startResearch({ ...configuredOptions(config, directory, problem), driverFactory }) : startResume({ directory, driverFactory });
      if (!first) resumes++;
      const off = handle.subscribe(event => {
        eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1;
        if (event.type === "progress") { maxRssBytes = Math.max(maxRssBytes, process.memoryUsage().rss); }
      });
      const remaining = targetMs - (performance.now() - began), last = remaining <= sliceMs;
      const timer = setTimeout(() => { last ? handle.cancel() : handle.pause(); }, Math.max(1, Math.min(sliceMs, remaining)));
      try { final = await handle.result; } finally { clearTimeout(timer); off(); }
      assert.equal(final.schemaVersion, 2); runId ??= final.runId; assert.equal(final.runId, runId); assert.ok(final.usage.global.modelRequests >= priorUsage); priorUsage = final.usage.global.modelRequests;
      samples.push({ elapsedMs: performance.now() - began, stateVersion: final.stateVersion, lifecycle: final.lifecycle, epoch: final.epochNumber, usage: final.usage.global, rssBytes: process.memoryUsage().rss });
      if (final.lifecycle === "paused") { pauses++; await delay(smoke ? 50 : 2000); }
      else assert.equal(final.lifecycle, "cancelled", `意外的外部阻塞：${JSON.stringify(final.blockers)}`);
    } while (final.lifecycle === "paused");
    assert.ok(pauses > 0 && resumes > 0); assert.ok(injectedFaults > 0); assert.ok(dispatches > 0); assert.equal(inspect(directory).exportStatus.current, true);
    const audited = await audit(directory, { exports: true }); const durationMs = performance.now() - began;
    let cursor, actualWorkers = 0;
    do { const page = readHistory(directory, { kind: "attempt", limit: 128, ...(cursor ? { cursor } : {}) }); actualWorkers += page.records.filter(record => record.data.origin === "real_tool" && record.data.executionStatus === "succeeded").length; cursor = page.nextCursor; } while (cursor);
    assert.ok(actualWorkers > 0); const satisfiesThirtyMinutes = !smoke && durationMs >= 1800000; if (!smoke) assert.ok(satisfiesThirtyMinutes);
    const report = { status: smoke ? "self_test_passed_not_endurance" : "passed", startedAt, finishedAt: new Date().toISOString(), actualDurationMs: durationMs, requestedDurationMs: targetMs, virtualTime: false, satisfiesThirtyMinutes, runId, directory, epochs: final.epochNumber, pauses, resumes, dispatches, injectedFaults, actualWorkers, usage: final.usage.global, maxRssBytes, samples, eventCounts, audit: audited, source: "real_wallclock+real_Pi+faux_provider+real_SymPy", liveRequests: 0, limitations: ["故障由本地脚本注入，不证明真实 Provider 网络可用性", "开放探索无自动成功；最后显式取消，不冒充数学完成", "短时 --self-test 不计入 30 分钟耐久证据"] };
    writeFileSync(join(root, "receipt.json"), JSON.stringify(report, null, 2) + "\n"); console.log(JSON.stringify({ receipt: join(root, "receipt.json"), ...report, samples: report.samples.length }));
  } catch (error) { console.error(String(error)); process.exitCode = 2; }
}
