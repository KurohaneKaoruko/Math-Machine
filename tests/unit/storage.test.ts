import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/storage/store.js";

test("SQLite atomically commits state, intent and event; exceptions and async callbacks roll back", () => {
  const dir = mkdtempSync(join(tmpdir(), "mm-store-"));
  const store = new RunStore(dir);
  store.initialize({ runId: "test", attempts: [] });
  store.update("intent", { id: "a1" }, s => { s.attempts.push({ id: "a1", status: "running" }); });
  const version = store.snapshot().stateVersion;
  assert.throws(() => store.update("bad", {}, s => { s.attempts.push({ id: "bad" }); throw new Error("injected rollback"); }));
  assert.throws(() => store.update("async", {}, async () => {}), /Async/);
  assert.equal(store.snapshot().stateVersion, version);
  assert.equal(store.snapshot().attempts.length, 1);
  assert.equal(store.events().length, 2);
  store.verify(); store.close();
  const ro = new RunStore(dir, true);
  assert.equal(ro.snapshot().attempts[0].id, "a1");
  assert.throws(() => ro.update("bad", {}, () => {}), /Read-only/);
  ro.close();
});

test("event mutation, missing events and modified state are diagnosed", () => {
  for (const attack of ["UPDATE events SET payload='{}' WHERE sequence=1", "DELETE FROM events WHERE sequence=1", "UPDATE state SET data=json_set(data,'$.runId','forged') WHERE id=1"]) {
    const store = new RunStore(mkdtempSync(join(tmpdir(), "mm-corrupt-")));
    store.initialize({ runId: "original" });
    store.update("next", {}, () => {});
    store.verify(); store.db.exec(attack);
    assert.throws(() => store.verify(), /integrity|mismatch|Missing/i); store.close();
  }
});
