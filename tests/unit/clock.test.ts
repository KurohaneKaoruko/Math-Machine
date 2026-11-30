import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunStore } from "../../src/storage/store.js";
import { activeTime, clockTransition, checkTime } from "../../src/runtime/clock.js";
import { Semaphore } from "../../src/runtime/semaphore.js";
test("controlled active clock excludes pause but absolute deadline still expires", () => {
  const store = new RunStore(mkdtempSync(join(tmpdir(), "mm-clock-"))); store.initialize({ deadline: new Date(500).toISOString(), activeTimeLimitMs: 100 });
  clockTransition(store, true, 10); clockTransition(store, false, 30);
  assert.equal(activeTime(store.snapshot().clock, 400), 20); checkTime(store.snapshot(), 400);
  assert.throws(() => checkTime(store.snapshot(), 501), /deadline/);
  clockTransition(store, true, 400); assert.equal(activeTime(store.snapshot().clock, 450), 70); clockTransition(store, false, 450); store.close();
});
test("a semaphore waiter does not execute or reserve until the barrier releases", async () => {
  const semaphore = new Semaphore(1); const release = await semaphore.acquire(); let reservations = 0;
  const pending = semaphore.use(async () => { reservations++; }); await Promise.resolve(); assert.equal(reservations, 0);
  release(); await pending; assert.equal(reservations, 1);
});
