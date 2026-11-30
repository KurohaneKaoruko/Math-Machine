import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { audit, configuredOptions, readHistory, startResearch } from "../dist/src/api/index.js";
import { preflightLiveResearch } from "../dist/src/evaluation/live-research.js";
import { mathFixtures } from "../dist/src/evaluation/suite.js";
import { redactor } from "../dist/src/storage/redaction.js";

const root = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir(), "mm-live-research-"));
if (process.argv[2]) { if (existsSync(root)) throw new Error("请选择不存在的新验收目录"); mkdirSync(root, { recursive: true, mode: 0o700 }); }
let report;
try {
  const enabled = process.env.MATH_MACHINE_LIVE === "1" && process.env.MATH_MACHINE_LIVE_RESEARCH === "1";
  const value = enabled && process.env.MATH_MACHINE_LIVE_CONFIG ? JSON.parse(readFileSync(process.env.MATH_MACHINE_LIVE_CONFIG, "utf8")) : undefined;
  const check = preflightLiveResearch(value);
  if (check.status === "blocked") report = { schemaVersion: 2, status: "blocked", liveValidated: false, ...check, root, nextCommand: "MATH_MACHINE_LIVE=1 MATH_MACHINE_LIVE_RESEARCH=1 MATH_MACHINE_LIVE_CONFIG=/absolute/path/continuous-live.json node scripts/live-research-acceptance.mjs", limitations: ["未执行真实模型研究；离线证据不能替代在线质量验收"] };
  else {
    const began = performance.now(), directory = join(root, "run"), config = check.config;
    const wallMs = config.activeTimeLimitMs + (config.execution?.cleanupTimeoutMs ?? 10000) + 10000;
    const handle = startResearch(configuredOptions(config, directory, mathFixtures[0].problem)), timer = setTimeout(() => handle.pause(), wallMs);
    let state; try { state = await handle.result; } finally { clearTimeout(timer); }
    const history = kind => { let cursor; const records = new Map(); do { const page = readHistory(directory, { kind, limit: 128, ...(cursor ? { cursor } : {}) }); for (const record of page.records) records.set(record.id, record.data); cursor = page.nextCursor; } while (cursor); return [...records.values()]; };
    const attempts = history("attempt"), reservations = history("reservation"), live = attempts.filter(attempt => attempt.kind === "model" && attempt.origin === "live"), workers = attempts.filter(attempt => attempt.kind === "math_tool" && attempt.origin === "real_tool" && attempt.executionStatus === "succeeded");
    const validated = state.lifecycle !== "failed" && live.some(attempt => attempt.executionStatus === "succeeded") && workers.length > 0 && live.every(attempt => attempt.parameters.provider === config.provider.provider && attempt.parameters.model === config.provider.model);
    report = { schemaVersion: 2, status: validated ? "live_research_executed" : "live_failed_or_incomplete", liveValidated: validated, root, directory, actualDurationMs: performance.now() - began, virtualTime: false, epochs: state.epochNumber, lifecycle: state.lifecycle, mathematicalOutcome: state.mathematicalOutcome, suspensionReason: state.suspensionReason, terminationReason: state.terminationReason, provider: config.provider.provider, model: config.provider.model, actualProviderRequests: live.length, successfulProviderRequests: live.filter(attempt => attempt.executionStatus === "succeeded").length, actualWorkerExecutions: workers.length, unknownReservations: reservations.filter(reservation => reservation.status === "unknown").map(reservation => ({ id: reservation.id, demand: reservation.demand, charged: reservation.charged, unknownMetrics: reservation.unknownMetrics })), usage: state.usage.global, audit: await audit(directory, { exports: true }), limitations: ["实际题目与当前资源授权下的真实在线执行，不是任意数学问题可解的证明", "未知远端消耗保留预留；估计费用不是账单", "不保证多个周期、30 分钟时长或模型研究质量达到任何预设水平"] };
    if (!validated) process.exitCode = 1;
  }
} catch (error) { report = { schemaVersion: 2, status: "blocked_or_failed", liveValidated: false, root, error: redactor()(String(error)), limitations: ["不把未知已发生费用计为零；检查可用运行账本和日志"] }; process.exitCode = 1; }
writeFileSync(join(root, "live-research-acceptance.json"), JSON.stringify(report, null, 2) + "\n"); console.log(JSON.stringify(report, null, 2));
