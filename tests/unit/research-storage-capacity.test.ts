import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { ResearchStore } from "../../src/storage/research-store.js";
import { ResearchPersistenceError, ResearchStorageCapacityError } from "../../src/storage/research-capacity.js";
import { researchHead } from "../fixtures/research.js";

test("storage reserve and hard capacity prevent new dispatch without deleting evidence", () => {
  let usedBytes = 0, freeBytes = 1024 * 1024 * 1024, dispatched = 0;
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-capacity-")), { capacityProbe: () => ({ usedBytes, freeBytes }) });
  try {
    store.initialize(researchHead()); store.writeFile("objects/evidence.json", "{\"exact\":true}\n");
    const original = readFileSync(join(store.directory, "objects/evidence.json"));
    const dispatch = () => { store.assertDispatchCapacity(); dispatched++; };
    freeBytes = 64 * 1024 * 1024 - 1;
    assert.throws(dispatch, ResearchStorageCapacityError); assert.equal(dispatched, 0);
    assert.throws(() => store.writeFile("objects/new.json", "new"), ResearchStorageCapacityError);
    const last = store.head();
    store.transact("storage_wait", {}, tx => { tx.head.lifecycle = "awaiting_resource"; tx.head.suspensionReason = "storage_capacity"; }, { emergencyCheckpoint: true });
    assert.equal(store.head().stateVersion, last.stateVersion + 1); assert.equal(store.head().lifecycle, "awaiting_resource");
    freeBytes = 1024 * 1024 * 1024; usedBytes = 1000;
    store.setStorageLimits({ maxStorageBytes: 1001, minFreeBytes: 0 });
    assert.throws(dispatch, ResearchStorageCapacityError); assert.equal(dispatched, 0);
    assert.deepEqual(readFileSync(join(store.directory, "objects/evidence.json")), original);
  } finally { store.close(); }
});
test("managed artifact bytes count against storage capacity across reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-capacity-bytes-"));
  const store = new ResearchStore(directory);
  try {
    store.initialize(researchHead());
    const before = store.assertDispatchCapacity(0).usedBytes;
    store.writeFile("objects/a.json", "x".repeat(20000));
    assert.equal(store.assertDispatchCapacity(0).usedBytes - before, 20000);
    store.writeFile("objects/a.json", "x".repeat(30000));
    assert.equal(store.assertDispatchCapacity(0).usedBytes - before, 30000);
    assert.throws(() => store.writeFile("../escape", "x"), /Unsafe/);
    assert.throws(() => store.writeFile("run.sqlite", "x"), /SQLite/);
  } finally { store.close(); }
  const reopened = new ResearchStore(directory);
  try { assert.ok(reopened.assertDispatchCapacity(0).usedBytes >= 30000); reopened.audit(); }
  finally { reopened.close(); }
});
test("an actual SQLite FULL failure rolls back and latches the last reliable commit", () => {
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-capacity-full-")));
  try {
    store.initialize(researchHead()); store.writeFile("objects/original", "retained");
    const before = store.head(), pages = (store.db.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
    store.db.exec(`PRAGMA max_page_count=${pages}`);
    let failure: ResearchPersistenceError | undefined;
    assert.throws(() => store.transact("actual_full", {}, tx => tx.put("note", "large", { text: randomBytes(100000).toString("hex") })), error => {
      assert.ok(error instanceof ResearchPersistenceError); failure = error;
      assert.deepEqual(error.lastReliableCommit, { stateVersion: before.stateVersion, lastCommitHash: before.lastCommitHash });
      assert.match(error.message, /not confirmed saved/); return true;
    });
    assert.deepEqual(store.head(), before); assert.equal(store.get("note", "large"), null);
    assert.throws(() => store.assertDispatchCapacity(), error => error === failure);
    assert.throws(() => store.transact("retry", {}, () => {}), error => error === failure);
    assert.equal(readFileSync(join(store.directory, "objects/original"), "utf8"), "retained");
    store.audit();
  } finally { store.close(); }
});
test("WAL maintenance is bounded, preserves a reader snapshot and does not change run state", () => {
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-capacity-wal-")));
  try {
    store.initialize(researchHead()); const before = store.head();
    const reader = new ResearchStore(store.directory, { readOnly: true });
    try {
      reader.readView(view => {
        assert.equal(view.head().stateVersion, before.stateVersion);
        store.transact("new_note", {}, tx => tx.put("note", "n", { text: "new" }));
        assert.equal(store.maintainWal(0).skipped, true);
        const maintenance = store.maintainWal(); assert.equal(maintenance.skipped, false);
        assert.equal(view.head().stateVersion, before.stateVersion);
      });
      const head = store.head(); store.maintainWal(); assert.deepEqual(store.head(), head); store.audit();
    } finally { reader.close(); }
  } finally { store.close(); }
});
