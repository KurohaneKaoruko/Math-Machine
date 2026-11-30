import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configuredOptions, inspect, parseConfig, parseProblemInput, readHistory, startResearch, startResume } from "math-machine";

// 独立公共 API 示例；只有 Mock 响应和实际本地 worker，不需要凭据。
const config = parseConfig(JSON.parse(readFileSync(new URL("../../configs/harness.continuous.mock.json", import.meta.url), "utf8")));
const problem = parseProblemInput(JSON.parse(readFileSync(new URL("./exploration.json", import.meta.url), "utf8")));
const directory = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "mm-continuous-example-"));
const events = [];
async function controlled(handle, action) {
  const off = handle.subscribe(event => { if (events.length < 16) events.push({ type: event.type, stateVersion: event.stateVersion }); });
  const timer = setTimeout(() => { action === "pause" ? handle.pause() : handle.cancel(); }, 1500);
  try { return await handle.result; } finally { clearTimeout(timer); off(); }
}
const paused = await controlled(startResearch(configuredOptions(config, directory, problem)), "pause");
assert.equal(paused.schemaVersion, 2); assert.equal(paused.lifecycle, "paused");
assert.equal(inspect(directory).exportStatus.current, true);
const cancelled = await controlled(startResume({ directory, driverFactory: configuredOptions(config, directory, problem).driverFactory }), "cancel");
assert.equal(cancelled.schemaVersion, 2); assert.equal(cancelled.lifecycle, "cancelled");
assert.equal(cancelled.runId, paused.runId); assert.ok(cancelled.usage.global.modelRequests >= paused.usage.global.modelRequests);
console.log(JSON.stringify({ directory, runId: cancelled.runId, schemaVersion: 2, lifecycle: cancelled.lifecycle, mathematicalOutcome: cancelled.mathematicalOutcome, epochs: cancelled.epochNumber, usage: cancelled.usage.global, history: readHistory(directory, { kind: "task", limit: 2 }), events, evidenceOrigin: "mock_roles+real_math_worker", virtualTime: false, liveRequests: 0 }));
