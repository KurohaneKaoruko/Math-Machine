import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

test("external API consumer observes continuous handles, cooldown and intervention results without private repository imports", { timeout: 30000 }, () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-public-consumer-")), entry = join(directory, "consumer.mjs");
  writeFileSync(entry, `
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startResearch, research, demoDriverFactory, inspect, readHistory, readConfiguration } from ${JSON.stringify(new URL("../../src/api/index.js", import.meta.url).href)};
const root = ${JSON.stringify(directory)};
const problem = { original:'在实数域求 x²−1=0 的全部解。', operation: 'equation', expression: {kind:'operation',op:'add',args:[{kind:'operation',op:'power',args:[{kind:'symbol',name:'x'},{kind:'integer',value:'2'}]},{kind:'integer',value:'-1'}]}, variables: { x: { kind: 'real' } }, quantifiers:[], degeneracies:[], assumptions: [], ambiguities: [], goal: { kind: 'all', statement: '求全部实根', obligations: ['original_domain','all_solutions'] } };
let resolved = false, observed = false, calls = 0;
const driverFactory = (task, context) => { const driver = demoDriverFactory(task, context); driver.streamFn = async (model, input, request) => { calls++; await request?.onResponse?.({ status: 429, headers: {} }, model); throw new Error('rate limited offline fixture'); }; return driver; };
const handle = startResearch({ directory: join(root,'cooldown'), problem, driverFactory, retry: { maxAttempts: 1, baseDelayMs: 0 }, activeTimeLimitMs: 10000 });
handle.result.then(() => { resolved = true; });
const unsubscribe = handle.subscribe(event => { if (event.type === 'research_provider_cooldown_entered' || handle.snapshot()?.lifecycle === 'waiting_retry') observed = true; });
for (let i=0;i<200 && handle.snapshot()?.lifecycle !== 'waiting_retry';i++) await delay(10);
const cooling = handle.snapshot(); assert.equal(cooling.schemaVersion,2); assert.equal(cooling.lifecycle,'waiting_retry'); assert.ok(cooling.nextWakeAt); assert.ok(cooling.remainingObligations.length);
await delay(30); assert.equal(resolved,false); assert.equal(calls,1); assert.equal(Object.isFrozen(cooling),true); handle.pause();
const paused = await handle.result; assert.equal(paused.lifecycle,'paused'); assert.equal(paused.schemaVersion,2); assert.equal(paused.mathematicalOutcome,'unresolved'); assert.equal(calls,1); unsubscribe();
assert.equal(inspect(handle.directory).exportStatus.current,true); assert.equal(readConfiguration(handle.directory).execution.mode,'continuous');
const first = readHistory(handle.directory,{ limit: 2 }); assert.equal(first.records.length,2); assert.ok(first.nextCursor); assert.equal(readHistory(handle.directory,{limit:2,cursor:first.nextCursor}).stateVersion,first.stateVersion);
const done = await research({ directory:join(root,'done'), problem, driverFactory:demoDriverFactory, activeTimeLimitMs:10000 }); assert.equal(done.schemaVersion,2); assert.equal(done.lifecycle,'completed'); assert.equal(done.mathematicalOutcome,'established');
const bounded = await research({ directory:join(root,'bounded'), problem, driverFactory:demoDriverFactory, execution:{mode:'bounded'} }); assert.equal(bounded.schemaVersion,1); assert.equal(bounded.lifecycle,'completed');
const input = await research({ directory:join(root,'input'), problem:{...problem,ambiguities:['clarify:goal']}, driverFactory:demoDriverFactory }); assert.equal(input.lifecycle,'awaiting_input'); assert.equal(input.counts.tasks,0);
const resource = await research({ directory:join(root,'resource'), problem, driverFactory:demoDriverFactory, budget:{global:{planningRounds:null,modelRequests:0,toolExecutions:null,tokens:null,timeMs:null,costUsd:null},branch:{planningRounds:null,modelRequests:null,toolExecutions:null,tokens:null,timeMs:null,costUsd:null}} }); assert.equal(resource.lifecycle,'awaiting_resource'); assert.equal(resource.usage.global.modelRequests,0);
const cancelledHandle = startResearch({directory:join(root,'cancel'),problem,driverFactory:demoDriverFactory}); cancelledHandle.cancel(); const cancelled = await cancelledHandle.result; assert.equal(cancelled.lifecycle,'cancelled'); assert.equal(cancelled.usage.global.modelRequests,0);
assert.equal(observed,true); console.log(JSON.stringify({ schemaVersion:2, scenarios: ['active_handle','cooldown_pending','pause','completion','bounded','input_wait','resource_wait','cancel'], origin:'offline_mock', liveRequests:0 }));
`);
  const result = spawnSync(process.execPath, [entry], { encoding: "utf8", timeout: 25000 });
  assert.equal(result.status, 0, result.stderr); const receipt = JSON.parse(result.stdout); assert.equal(receipt.scenarios.length, 8); assert.equal(receipt.liveRequests, 0);
});
