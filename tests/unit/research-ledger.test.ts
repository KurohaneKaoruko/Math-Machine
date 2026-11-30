import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ResearchStore } from "../../src/storage/research-store.js";
import { researchHead } from "../fixtures/research.js";

function open() { const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-ledger-"))); store.initialize(researchHead()); return store; }
test("research ledger aggregates global, semantic branch and epoch usage without resetting earlier usage", () => {
  const store = open();
  try {
    for (const [id, branchId, epochId] of [["r1", "b1", "e1"], ["r2", "b1", "e2"], ["r3", "b2", "e3"]]) store.transact("reserve", {}, tx => tx.reserve({ id: id!, branchId: branchId!, epochId: epochId!, kind: "model", demand: { modelRequests: 1, tokens: 100, costUsd: 0.5 } }));
    assert.equal(store.usage("global", "run-research").modelRequests, 3);
    assert.equal(store.usage("branch", "b1").modelRequests, 2); assert.equal(store.usage("epoch", "e2").modelRequests, 1);
    store.transact("settle", {}, tx => tx.settle("r1", { tokens: 50, costUsd: 0.2 }, "provider_usage"));
    assert.equal(store.usage("global", "run-research").tokens, 250);
    assert.equal(store.usage("branch", "b1").costUsd, 0.7);
    const before = store.usage("global", "run-research");
    store.transact("settle_again", {}, tx => tx.settle("r1", { tokens: 0, costUsd: 0 }, "duplicate"));
    assert.deepEqual(store.usage("global", "run-research"), before); store.audit();
  } finally { store.close(); }
});
test("unknown settlements retain conservative reservations and actual overruns are recorded", () => {
  const store = open();
  try {
    store.transact("reserve", {}, tx => tx.reserve({ id: "r1", branchId: "b", epochId: "e", kind: "model", demand: { modelRequests: 1, tokens: 100, costUsd: 1 } }));
    assert.throws(() => store.transact("false_zero", {}, tx => tx.settle("r1", { costUsd: 0 }, "unknown", ["costUsd"])), /Unknown/);
    const settlement = store.transact("interrupted", {}, tx => tx.settle("r1", null, "interrupted_unknown", ["tokens", "costUsd"])).result;
    assert.equal(settlement.status, "unknown"); assert.equal(store.usage("global", "run-research").costUsd, 1);
    store.transact("reserve_second", {}, tx => tx.reserve({ id: "r2", branchId: "b", epochId: "e2", kind: "model", demand: { tokens: 10 } }));
    const actual = store.transact("overrun", {}, tx => tx.settle("r2", { tokens: 12 }, "provider_usage")).result;
    assert.deepEqual(actual.breaches, ["tokens"]); assert.equal(store.usage("global", "run-research").tokens, 112); store.audit();
  } finally { store.close(); }
});
test("ledger mutation errors roll back reservations and all aggregate indexes together", () => {
  const store = open();
  try {
    assert.throws(() => store.transact("rollback", {}, tx => { tx.reserve({ id: "r1", branchId: "b", epochId: "e", kind: "model", demand: { modelRequests: 1 } }); throw new Error("injected"); }));
    assert.equal(store.get("reservation", "r1"), null); assert.equal(store.usage("global", "run-research").modelRequests, 0);
    assert.throws(() => store.transact("bad_demand", {}, tx => tx.reserve({ id: "r1", branchId: "b", epochId: "e", kind: "model", demand: { tokens: 0.5 } })), /demand/);
    store.audit();
  } finally { store.close(); }
});
test("ordinary reads detect aggregate tampering and full audit reconstructs reservation indexes", () => {
  for (const attack of ["UPDATE usage_totals SET amount=0 WHERE metric='tokens'", "UPDATE reservations SET status='unknown'", "DELETE FROM usage_totals", "DELETE FROM reservations"]) {
    const store = open();
    try {
      store.transact("reserve", {}, tx => tx.reserve({ id: "r1", branchId: "b", epochId: "e", kind: "model", demand: { tokens: 10 } })); store.audit();
      store.db.exec(attack);
      if (attack.includes("usage_totals")) assert.throws(() => store.usage("global", "run-research"), /integrity/);
      assert.throws(() => store.audit(), /integrity/);
    } finally { store.close(); }
  }
});
test("two actual writer processes cannot lose aggregate updates", async () => {
  const store = open(), directory = store.directory; store.close();
  const code = `import { ResearchStore } from './dist/src/storage/research-store.js';
    const store = new ResearchStore(process.argv[1]);
    store.transact('reserve', {}, tx => tx.reserve({id: process.argv[2],branchId:'b',epochId:process.argv[2],kind:'model',demand:{modelRequests:1,tokens:10,costUsd:0.2}})); store.close();`;
  const outcomes = await Promise.all(["r1", "r2"].map(id => new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, directory, id], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = ""; child.stderr.on("data", chunk => { stderr += chunk; }); child.once("error", reject); child.once("exit", code => resolve({ code, stderr }));
  })));
  for (const outcome of outcomes) assert.equal(outcome.code, 0, outcome.stderr);
  const reader = new ResearchStore(directory, { readOnly: true });
  try { assert.equal(reader.usage("global", "run-research").modelRequests, 2); assert.equal(reader.usage("branch", "b").tokens, 20); assert.equal(reader.usage("global", "run-research").costUsd, 0.4); reader.audit(); }
  finally { reader.close(); }
});

test("research writer initialization installs its bounded busy handler before contended WAL setup", async () => {
  const store = open(), directory = store.directory; store.close();
  const code = `import { DatabaseSync } from 'node:sqlite';
    const db=new DatabaseSync(process.argv[1]+'/run.sqlite');db.exec('BEGIN IMMEDIATE');
    process.stdout.write('locked\\n');setTimeout(()=>{db.exec('COMMIT');db.close();},250);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code, directory], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = ""; child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  try {
    await new Promise<void>((resolve, reject) => { child.stdout.once("data", () => resolve()); child.once("error", reject); child.once("exit", code => reject(new Error(`锁定前退出：${code} ${stderr}`))); });
    const writer = new ResearchStore(directory);
    try { assert.equal((writer.db.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout, 2000); writer.audit(); }
    finally { writer.close(); }
    assert.equal(await exited, 0, stderr);
  } finally { if (child.exitCode === null) child.kill("SIGKILL"); }
});
