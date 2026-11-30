import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { researchEngineFixture } from "../fixtures/research-engine.js";
import { exportResearch, readResearchExport, researchExportStatus, checkpointResearch } from "../../src/research/exports.js";
import { requestResearchControl, finishResearchControl, suspendResearch } from "../../src/research/lifecycle.js";
import { auditResearchExports, inspectResearch, readResearchHistory, rebuildResearchExports } from "../../src/research/inspection.js";
import { RunLock } from "../../src/storage/lock.js";

test("checkpoint appends immutable bounded history/events shards, binds one version, and never rewrites old history", async () => {
  const { store } = researchEngineFixture();
  try {
    for (let i = 0; i < 1200; i += 100) store.transact("export_history_fixture", {}, tx => { for (let j = i; j < i + 100; j++) tx.put("scope_status", `archive-${j}`, { runId: tx.head.runId, text: "历史".repeat(50) }, 0); });
    const first = await exportResearch(store), tip = JSON.parse(readResearchExport(store.directory, first.history.tip!).toString()), oldPath = join(store.directory, tip.page.path), oldStat = statSync(oldPath), oldBytes = readFileSync(oldPath);
    const version = store.head().stateVersion; store.transact("new_delta_fixture", {}, tx => tx.put("scope_status", "one-new", { runId: tx.head.runId }, 0));
    const written: string[] = []; const second = await exportResearch(store, { onPage: ref => { written.push(ref.path); } });
    assert.equal(second.stateVersion, version + 1); assert.equal(second.history.records, first.history.records + 1); assert.equal(second.history.pages, first.history.pages + 1);
    assert.equal(written.filter(path => path.startsWith("history/page-")).length, 1); assert.deepEqual(readFileSync(oldPath), oldBytes); assert.equal(statSync(oldPath).mtimeMs, oldStat.mtimeMs); assert.equal(researchExportStatus(store).current, true);
    for (const ref of second.exports.filter(ref => ref.path.endsWith(".json"))) { const value = JSON.parse(readResearchExport(store.directory, ref).toString()); assert.equal(value.stateVersion, second.stateVersion); assert.ok(!("attempts" in value)); assert.equal(value.history.count, second.history.records); }
    assert.ok(Buffer.byteLength(JSON.stringify(second)) < 4096); store.audit();
  } finally { store.close(); }
});
test("interrupted exports stay visibly stale, explicit rebuild streams original records without external work, and full audit detects older page corruption", async () => {
  const { store } = researchEngineFixture();
  try {
    const first = await exportResearch(store); store.transact("stale_fixture", {}, tx => tx.put("scope_status", "new-record", { runId: tx.head.runId }, 0));
    assert.equal(inspectResearch(store.directory).exportStatus.current, false);
    const abort = new AbortController(); await assert.rejects(exportResearch(store, { signal: abort.signal, onPage: ref => { if (ref.path.startsWith("history/page")) abort.abort(new Error("fixture_interrupt_export")); } }), /fixture_interrupt_export|abort/i);
    assert.equal(researchExportStatus(store).current, false); const version = store.head().stateVersion, attempts = store.head().counts.tasks;
    const rebuilt = await rebuildResearchExports(store.directory); assert.equal(rebuilt.stateVersion, version); assert.equal(store.head().stateVersion, version); assert.equal(store.head().counts.tasks, attempts);
    const audited = await auditResearchExports(store); assert.equal(audited.current, true);
    let count = 0, cursor: string | undefined;
    do { const page = readResearchHistory(store.directory, { limit: 2, ...(cursor ? { cursor } : {}) }); count += page.records.length; cursor = page.nextCursor ?? undefined; } while (cursor);
    assert.equal(count, rebuilt.history.records);
    const index = JSON.parse(readResearchExport(store.directory, rebuilt.history.tip!).toString()); writeFileSync(join(store.directory, index.page.path), "corrupt page");
    await assert.rejects(auditResearchExports(store), /digest mismatch/); assert.equal(first.stateVersion < version, true); store.audit();
  } finally { store.close(); }
});
test("read-only inspect and stable history pages are available during an active sole-writer lock", async () => {
  const { store } = researchEngineFixture(), lock = new RunLock(store.directory);
  try {
    const version = store.head().stateVersion, page = readResearchHistory(store.directory, { limit: 2 });
    store.transact("active_inspect_fixture", {}, tx => tx.put("scope_status", "later", { runId: tx.head.runId }, 0));
    const snapshot = inspectResearch(store.directory); assert.equal(snapshot.stateVersion, version + 1); assert.equal(snapshot.tasks.length, 0);
    const next = readResearchHistory(store.directory, { limit: 2, cursor: page.nextCursor! }); assert.equal(next.stateVersion, page.stateVersion); assert.ok(next.records.every(row => row.sequence <= page.stateVersion));
    await assert.rejects(rebuildResearchExports(store.directory), /active writer/);
  } finally { lock.release(); store.close(); }
});
test("thirty-second periodic checkpoints and immediate pause/wait/terminal checkpoints do not mutate research", async () => {
  const { store } = researchEngineFixture(); let tick: () => void = () => {}, errors = 0;
  try {
    const monitor = checkpointResearch(store, { onError: () => { errors++; }, schedule: (callback, ms) => { assert.equal(ms, 30000); tick = callback; return () => {}; } });
    tick(); await monitor.flush(); assert.equal(researchExportStatus(store).current, true);
    requestResearchControl(store, "pause"); finishResearchControl(store); await monitor.flush();
    assert.equal(JSON.parse(readFileSync(join(store.directory, "result.json"), "utf8")).lifecycle, "paused");
    store.transact("wait_checkpoint_fixture", {}, tx => { tx.head.lifecycle = "running"; });
    suspendResearch(store, { kind: "resource", reason: "fixture_limit", requiredAction: "显式授权", affectedIds: [], sourceRefs: [] }); await monitor.flush();
    assert.equal(JSON.parse(readFileSync(join(store.directory, "result.json"), "utf8")).lifecycle, "awaiting_resource");
    requestResearchControl(store, "cancel"); finishResearchControl(store); await monitor.flush();
    assert.equal(JSON.parse(readFileSync(join(store.directory, "result.json"), "utf8")).lifecycle, "cancelled");
    const version = store.head().stateVersion; await monitor.stop(); assert.equal(store.head().stateVersion, version); assert.equal(errors, 0);
  } finally { store.close(); }
});
