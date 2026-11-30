import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ResearchStore } from "../../src/storage/research-store.js";
import { canonical, digest } from "../../src/storage/store.js";
import { researchHead } from "../fixtures/research.js";

function fixture() {
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-integrity-"))); store.initialize(researchHead());
  store.transact("records_added", {}, tx => {
    tx.put("note", "note-1", { text: "first", branchId: "branch-1" });
    tx.put("task", "task-1", { executionStatus: "pending" });
    tx.link("task", "task-1", "uses", "note", "note-1");
    return { id: "note-1" };
  }, { actionKey: "add-records" });
  store.transact("note_updated", {}, tx => tx.put("note", "note-1", { text: "second", branchId: "branch-1" }, 1));
  return store;
}
test("research integrity binds record revisions, current indexes, actions and head to the commit chain", () => {
  const attacks = [
    "UPDATE records SET data='{}' WHERE kind='note'",
    "UPDATE record_versions SET data='{}' WHERE kind='note' AND revision=1",
    "UPDATE records SET branch_id='forged' WHERE kind='note'",
    "DELETE FROM records WHERE kind='note'",
    "DELETE FROM record_versions WHERE kind='note' AND revision=1",
    "UPDATE commits SET payload='{\"tampered\":true}' WHERE sequence=3",
    "DELETE FROM commits WHERE sequence=2",
    "UPDATE run_head SET data=json_set(data,'$.epochNumber',99) WHERE id=1",
    "UPDATE relations SET to_id='missing'",
    "DELETE FROM relations",
    "UPDATE unique_actions SET result='null'",
    "DELETE FROM unique_actions",
  ];
  for (const sql of attacks) {
    const store = fixture();
    try { store.audit(); store.db.exec(sql); assert.throws(() => store.audit(), /integrity|mismatch|Missing/i, sql); }
    finally { store.close(); }
  }
});
test("rehashed data without the corresponding committed version is rejected on ordinary record reads", () => {
  const store = fixture();
  try {
    const row = store.get("note", "note-1")!, data = { text: "forged", branchId: "branch-1" };
    const hash = digest({ kind: "note", id: "note-1", revision: row.revision, data });
    store.db.prepare("UPDATE records SET data=?,sha256=? WHERE kind='note'").run(canonical(data), hash);
    assert.throws(() => store.get("note", "note-1"), /integrity/);
  } finally { store.close(); }
});
test("self-consistent head edits cannot override the last committed head", () => {
  const store = fixture();
  try {
    const head = store.head(); head.epochNumber = 99;
    store.db.prepare("UPDATE run_head SET data=?,sha256=?").run(canonical(head), digest({ ...head, lastCommitHash: "0".repeat(64) }));
    assert.throws(() => store.head(), /integrity/);
  } finally { store.close(); }
});
test("explicit history audit is paged, cancellable and read-only with respect to run state", () => {
  const store = fixture();
  try {
    for (let i = 0; i < 300; i++) store.transact("long_history", { i }, tx => tx.put("note", "long-note", { i }));
    const head = store.head(), pages: number[] = [];
    const audit = store.audit({ onProgress: p => pages.push(p.commits) });
    assert.equal(audit.commits, 303); assert.equal(audit.revisions, 304); assert.deepEqual(pages, [128, 256]);
    assert.deepEqual(store.head(), head);
    const abort = new AbortController(); abort.abort(new Error("stop audit"));
    assert.throws(() => store.audit({ signal: abort.signal }), /stop audit/);
    assert.deepEqual(store.head(), head);
  } finally { store.close(); }
});
