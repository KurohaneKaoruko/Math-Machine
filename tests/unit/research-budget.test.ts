import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { parseConfig } from "../../src/runtime/config.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { reserveResearch, settleResearch, ResearchBudgetError } from "../../src/research/budget.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { researchHead } from "../fixtures/research.js";

function fixture(global = 3, local = 2) {
  const policy = resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" }, execution: { epoch: { modelRequests: local } } }), "research");
  policy.budget.global.modelRequests = global; policy.budget.branch.modelRequests = global;
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-budget-"))); store.initialize(researchHead()); initializeResearchAuthorization(store, policy);
  store.transact("scopes", {}, tx => {
    tx.put("branch", "b", { runId: tx.head.runId });
    for (const id of ["e1", "e2", "e3"]) tx.put("epoch", id, { runId: tx.head.runId, branchId: "b", phase: "created" });
  });
  return store;
}
const request = (epochId: string, id?: string) => ({ branchId: "b", epochId, kind: "model", demand: { modelRequests: 1, tokens: 100 }, ...(id ? { id } : {}) });
test("new epochs refresh only local balances, not cumulative or unknown reservations", () => {
  const store = fixture();
  try {
    const first = reserveResearch(store, request("e1")); settleResearch(store, first, null, "interrupted_unknown", undefined, ["tokens"]);
    reserveResearch(store, request("e1"));
    assert.throws(() => reserveResearch(store, request("e1")), error => error instanceof ResearchBudgetError && error.local);
    reserveResearch(store, request("e2"));
    assert.throws(() => reserveResearch(store, request("e3")), error => error instanceof ResearchBudgetError && !error.local);
    assert.equal(store.usage("global", "run-research").modelRequests, 3); assert.equal(store.usage("branch", "b").tokens, 300);
    assert.equal(store.get("reservation", first)!.data.status, "unknown");
    store.audit();
  } finally { store.close(); }
});
test("reservation intent rolls back with its authorization check and retries are idempotent", () => {
  const store = fixture();
  try {
    assert.throws(() => reserveResearch(store, request("e1", "r1"), tx => { tx.put("task", "intent", {}); throw new Error("injected"); }));
    assert.equal(store.get("task", "intent"), null); assert.equal(store.usage("global", "run-research").modelRequests, 0);
    let intents = 0;
    const reserve = () => reserveResearch(store, request("e1"), tx => { intents++; tx.put("task", "intent", { reservation: "linked" }); }, "request-once");
    assert.equal(reserve(), reserve()); assert.equal(intents, 1); assert.equal(store.usage("global", "run-research").modelRequests, 1);
    assert.throws(() => reserveResearch(store, { ...request("e1"), branchId: "missing" }), /scope/);
  } finally { store.close(); }
});
test("reopen preserves grants, cumulative consumption and unknown costs without changing routes", () => {
  const store = fixture(); const directory = store.directory;
  const id = reserveResearch(store, request("e1")); settleResearch(store, id, null, "unknown");
  store.transact("route_changed", {}, tx => tx.put("route", "another-method", { branchId: "b" })); store.close();
  const reopened = new ResearchStore(directory);
  try {
    reopened.audit(); assert.equal(reopened.usage("global", "run-research").modelRequests, 1);
    reserveResearch(reopened, request("e2")); assert.equal(reopened.usage("branch", "b").modelRequests, 2);
    assert.equal(reopened.get("reservation", id)!.data.status, "unknown");
  } finally { reopened.close(); }
});
test("two real processes competing for the last cumulative call admit only one reservation", async () => {
  const store = fixture(1); const directory = store.directory; store.close();
  const code = `import {ResearchStore} from './dist/src/storage/research-store.js'; import {reserveResearch,ResearchBudgetError} from './dist/src/research/budget.js';
  const s=new ResearchStore(process.argv[1]);try{reserveResearch(s,{branchId:'b',epochId:process.argv[2],kind:'model',demand:{modelRequests:1}});process.stdout.write('reserved')}catch(e){if(e instanceof ResearchBudgetError)process.stdout.write('blocked');else throw e}finally{s.close()}`;
  const results = await Promise.all(["e1", "e2"].map(epoch => new Promise<string>((resolve, reject) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", code, directory, epoch], { stdio: ["ignore", "pipe", "pipe"] }); let stdout = "", stderr = "";
    p.stdout.on("data", b => { stdout += b; }); p.stderr.on("data", b => { stderr += b; }); p.once("error", reject); p.once("exit", code => code === 0 ? resolve(stdout) : reject(new Error(stderr)));
  })));
  assert.deepEqual(results.sort(), ["blocked", "reserved"]);
  const reader = new ResearchStore(directory, { readOnly: true }); try { assert.equal(reader.usage("global", "run-research").modelRequests, 1); reader.audit(); } finally { reader.close(); }
});
