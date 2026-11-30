import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { beginResearchEpoch, openResearchEpoch } from "../../src/research/controller.js";
import { buildResearchContext, contextBytes } from "../../src/research/context.js";
import { bindResearchTask, makeResearchTask } from "../../src/research/task-identity.js";
import { reserveResearch, settleResearch } from "../../src/research/budget.js";
import { researchSnapshot } from "../../src/research/snapshot.js";
import { executeResearchTask } from "../../src/research/execution.js";
import { submitCandidate } from "../../src/verification/claims.js";
import { exportResearch } from "../../src/research/exports.js";
import { auditResearchExports } from "../../src/research/inspection.js";
import { researchEngineFixture } from "../fixtures/research-engine.js";
import { scriptedResearchDriver } from "../fixtures/research.js";

test("10000 retained historical records and 1000 later ledger changes keep the same hot task, contexts, inspections and transaction serialization bounded", { timeout: 180000 }, async () => {
  const root = mkdtempSync("/tmp/opencode/mm-research-growth-"), start = performance.now();
  const { store, problem, branch, route } = researchEngineFixture({ epoch: { modelRequests: 2000 } });
  const epoch = openResearchEpoch(store)!; beginResearchEpoch(store, epoch.id);
  const identity = { epochId: epoch.id, routeId: route.id, planRevision: "growth-plan", nodeKey: "hot-solver" }, task = makeResearchTask(problem.runId, problem, "solver", branch, identity);
  store.transact("growth_hot_task", {}, tx => { tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); });
  function measured<T>(operation: () => T) { const before = { ...store.metrics }, began = performance.now(), value = operation(); return { value, rowsRead: store.metrics.rowsRead - before.rowsRead, serializedBytes: store.metrics.serializedBytes - before.serializedBytes, durationMs: performance.now() - began }; }
  const reserve = () => reserveResearch(store, { branchId: branch.id, epochId: epoch.id, kind: "offline_synthetic_growth_fixture", demand: { modelRequests: 1 } });
  const settle = (id: string) => settleResearch(store, id, { modelRequests: 1, tokens: 0, costUsd: 0 }, "offline_synthetic_ledger_workload_no_external_call");
  const warmup = reserve(); settle(warmup);
  const baselineContext = measured(() => buildResearchContext(store, task)), baselineInspect = measured(() => researchSnapshot(store));
  const baselineReserve = measured(reserve), baselineSettle = measured(() => settle(baselineReserve.value));
  const rows: { change: number; reserveRows: number; reserveBytes: number; settleRows: number; settleBytes: number; inspectRows: number; snapshotBytes: number; contextRows: number; projectedInputBytes: number; rssBytes: number }[] = [];
  try {
    // 合成的冷历史元数据，不伪装为真实模型输出或数学证据；全部通过正式追加事务保存。
    for (let batch = 0; batch < 10000; batch += 100) store.transact("retained_history_growth_fixture", { batch }, tx => {
      for (let i = batch; i < batch + 100; i++) tx.put("scope_status", `historical-growth-${String(i).padStart(5, "0")}`, { runId: problem.runId, category: "synthetic_archived_metadata", originalProblemId: problem.id, ordinal: i, publicSummary: "合成存储负载，不是数学成果。".repeat(8) }, 0);
    });
    assert.ok(store.head().counts.records >= 10000);
    for (let change = 0; change < 1000; change++) {
      const reserved = measured(reserve), settled = measured(() => settle(reserved.value));
      const context = measured(() => buildResearchContext(store, task)), inspected = measured(() => researchSnapshot(store));
      assert.deepEqual(context.value, baselineContext.value); assert.equal(context.rowsRead, baselineContext.rowsRead); assert.equal(contextBytes(context.value), contextBytes(baselineContext.value));
      assert.deepEqual(inspected.value.tasks, baselineInspect.value.tasks); assert.deepEqual(inspected.value.originalProblem, problem); assert.equal(inspected.rowsRead, baselineInspect.rowsRead);
      assert.ok(reserved.rowsRead <= baselineReserve.rowsRead + 12); assert.ok(settled.rowsRead <= baselineSettle.rowsRead + 12);
      assert.ok(reserved.serializedBytes <= baselineReserve.serializedBytes + 512); assert.ok(settled.serializedBytes <= baselineSettle.serializedBytes + 512);
      const snapshotBytes = Buffer.byteLength(JSON.stringify(inspected.value)); assert.ok(snapshotBytes < 10000);
      rows.push({ change, reserveRows: reserved.rowsRead, reserveBytes: reserved.serializedBytes, settleRows: settled.rowsRead, settleBytes: settled.serializedBytes, inspectRows: inspected.rowsRead, snapshotBytes, contextRows: context.rowsRead, projectedInputBytes: contextBytes(context.value), rssBytes: process.memoryUsage().rss });
    }
    const actualPiRequestBytes: number[] = [];
    await executeResearchTask(store, task, { driverFactory: () => {
      const driver = scriptedResearchDriver([fauxAssistantMessage([fauxToolCall("submit_candidate", { statement: "历史增长后的公开草稿，尚未经过数学验证", derivation: [], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [] })], { stopReason: "toolUse" }), fauxAssistantMessage('{"submitted":true}')], "growth-offline");
      const stream = driver.streamFn; driver.streamFn = (model, input, options) => { actualPiRequestBytes.push(Buffer.byteLength(JSON.stringify(input))); return stream(model, input, options); }; return driver;
    } }, (payload, current) => submitCandidate(store, current, payload));
    assert.equal(actualPiRequestBytes.length, 2); assert.ok(actualPiRequestBytes.every(bytes => bytes <= 65536));
    const watermark = store.head().stateVersion, count = store.head().counts.revisions; let cursor: string | undefined, paged = 0;
    do { const page = store.history({ limit: 128, ...(cursor ? { cursor } : {}) }); assert.equal(page.stateVersion, watermark); assert.ok(page.records.length <= 128); paged += page.records.length; cursor = page.nextCursor ?? undefined; } while (cursor);
    assert.equal(paged, count); assert.ok(paged > 10000);
    const auditStart = performance.now(), audit = store.audit(); const fullAuditDurationMs = performance.now() - auditStart;
    await exportResearch(store); const exportAudit = await auditResearchExports(store);
    const receipt = { node: process.version, directory: store.directory, actualDurationMs: performance.now() - start, virtualTime: false, seedHistoryRecords: 10000, subsequentChanges: 1000, retainedRecords: store.head().counts.records, historicalRevisions: count, paged, stateVersion: watermark, actualPiRequests: actualPiRequestBytes.length, actualPiRequestBytes, maxRows: { reserve: Math.max(...rows.map(row => row.reserveRows)), settle: Math.max(...rows.map(row => row.settleRows)), inspect: Math.max(...rows.map(row => row.inspectRows)), context: Math.max(...rows.map(row => row.contextRows)) }, maxSerializedBytes: { reserve: Math.max(...rows.map(row => row.reserveBytes)), settle: Math.max(...rows.map(row => row.settleBytes)), snapshot: Math.max(...rows.map(row => row.snapshotBytes)) }, maxProjectedInputBytes: Math.max(...rows.map(row => row.projectedInputBytes)), rssBytes: { before: rows[0]!.rssBytes, maximum: Math.max(...rows.map(row => row.rssBytes)), after: process.memoryUsage().rss }, fullAuditDurationMs, audit, exportAudit, samples: rows, origin: "synthetic_cold_history+synthetic_ledger+real_Pi_faux_role", liveRequests: 0, limitations: ["合成历史与账本负载不是模型调用或数学成果", "只在增长后真实执行两个 Mock 模型请求，无在线请求", "RSS 只记录，不使用机器相关阈值替代有界性断言", "显式完整审计允许全量成本；热读取行数为应用加载的记录及校验，不是 SQLite 内部虚拟机步数"] };
    writeFileSync(join(root, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n"); console.log(JSON.stringify({ receipt: join(root, "receipt.json"), records: receipt.retainedRecords, subsequentChanges: 1000, maxRows: receipt.maxRows, actualDurationMs: receipt.actualDurationMs }));
  } finally { store.close(); }
});
