import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { runResearchEngine } from "../../src/research/epoch.js";
import { readAuthorization } from "../../src/research/authorization.js";
import { researchSnapshot } from "../../src/research/snapshot.js";
import { exportResearch } from "../../src/research/exports.js";
import { auditResearchExports } from "../../src/research/inspection.js";
import { researchEngineFixture } from "../fixtures/research-engine.js";
import { researchEnduranceDriver } from "../fixtures/research-endurance.js";

test("100 real Pi epochs retain one root, distinct source-linked finite experiments and cumulative usage until a late exact candidate passes independent verification", { timeout: 300000 }, async () => {
  const root = mkdtempSync("/tmp/opencode/mm-100-epochs-"), started = performance.now(), rss = [process.memoryUsage().rss];
  const { store, problem } = researchEngineFixture(), { driverFactory, observations } = researchEnduranceDriver(store);
  const boundaries: { number: number; requests: number; outcome: string }[] = [];
  try {
    await runResearchEngine(store, { driverFactory, afterEpoch: epoch => {
      const head = store.head(), requests = store.usage("global", problem.runId).modelRequests;
      assert.equal(epoch.number, boundaries.length + 1); assert.equal(epoch.phase, "completed"); assert.equal(epoch.planningRounds, 1); assert.equal(head.rootProblemId, problem.id); assert.equal(head.runId, problem.runId);
      assert.ok(requests > (boundaries.at(-1)?.requests ?? 0));
      if (epoch.number < 100) { assert.equal(head.lifecycle, "running"); assert.notEqual(head.mathematicalOutcome, "established"); assert.equal(store.get("scope_status", "global-completion"), null); }
      boundaries.push({ number: epoch.number, requests, outcome: head.mathematicalOutcome }); rss.push(process.memoryUsage().rss);
    } });
    const result = researchSnapshot(store); assert.equal(result.lifecycle, "completed"); assert.equal(result.mathematicalOutcome, "established"); assert.equal(result.epochNumber, 100); assert.equal(boundaries.length, 100);
    const policy = store.readView(view => readAuthorization({ head: view.head(), get: view.get }).policy); assert.equal(policy.budget.global.modelRequests, null); assert.equal(policy.activeTimeLimitMs, null);
    assert.equal(result.usage.global.planningRounds, 100); assert.ok(result.usage.global.modelRequests >= 800);
    // 容量接续可增加有限任务；驱动容量预检也可重建投影，但都不能替代任何周期的四角色。
    const dispatchedRoles = observations.filter(value => value.requestBytes.length > 0);
    assert.ok(dispatchedRoles.length >= 400); assert.ok(new Set(observations.map(value => value.taskId)).size >= 400);
    for (let epoch = 1; epoch <= 100; epoch++) for (const role of ["orchestrator", "solver", "skeptic", "verifier"]) assert.ok(dispatchedRoles.some(value => value.epoch === epoch && value.role === role), `缺少周期 ${epoch} 的 ${role}`);
    assert.ok(observations.filter(value => value.epoch > 1 && value.role === "orchestrator").every(value => value.notes > 0));
    assert.ok(Math.max(...observations.flatMap(value => value.requestBytes)) <= policy.context.maxBytes);
    const claims = store.list({ kind: "claim", limit: 128 }); assert.ok(claims.length >= 100); assert.equal(claims.filter(row => row.data.kind === "established").length, 1); assert.ok(claims.filter(row => row.data.kind === "established").every(row => row.data.verificationMethod === "exact-check" && row.data.coverage.complete));
    const experiments = store.list({ kind: "evidence", limit: 128 }).filter(row => row.data.parameters.operation === "evaluate"); assert.equal(experiments.length, 99); assert.equal(new Set(experiments.map(row => JSON.stringify(row.data.parameters))).size, 99);
    assert.equal(store.list({ kind: "problem" }).length, 1); assert.equal(store.list({ kind: "note", limit: 128 }).length, 100); assert.ok(result.counts.routes >= 100); assert.equal(result.counts.epochs, 100);
    const audit = store.audit(); await exportResearch(store); await auditResearchExports(store);
    const receipt = { node: process.version, directory: store.directory, runId: result.runId, stateVersion: result.stateVersion, epochs: 100, delayedCandidateAt: 100, distinctExperiments: experiments.length, actualDurationMs: performance.now() - started, virtualTime: false, historicalRevisions: result.counts.revisions, usage: result.usage.global, dispatchedRoleTasks: dispatchedRoles.length, driverFactoryInvocations: observations.length, maxPiRequestContextBytes: Math.max(...observations.flatMap(value => value.requestBytes)), maxRssBytes: Math.max(...rss), boundaries, audit, origin: "scripted_faux_roles+real_Pi+real_SymPy+independent_gate", liveRequests: 0, limitations: ["晚期答案由脚本注入，不代表模型自主研究质量", "有限实验和历史量不等于原目标证明；仅最后独立数学门禁给出完成", "短时真实墙钟测试，不冒充 30 分钟耐久"] };
    writeFileSync(join(root, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n"); console.log(JSON.stringify({ receipt: join(root, "receipt.json"), epochs: 100, actualDurationMs: receipt.actualDurationMs, liveRequests: 0 }));
  } finally { store.close(); }
});
