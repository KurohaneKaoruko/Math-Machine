import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { defaultBudget, inspect } from "../../src/api/index.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mm-research-cli-")), config = join(root, "config.json");
  const value = { schemaVersion: 1, runRoot: root, provider: { mode: "mock" }, activeTimeLimitMs: 20000 };
  writeFileSync(config, JSON.stringify(value));
  const run = (args: string[], env = process.env) => {
    const processResult = spawnSync(process.execPath, ["dist/src/cli/main.js", ...args, "--json"], { encoding: "utf8", timeout: 25000, env });
    assert.equal(processResult.error, undefined); assert.equal(processResult.stdout.trim().split("\n").length, 1);
    return { code: processResult.status, value: JSON.parse(processResult.stdout), stderr: processResult.stderr };
  };
  return { root, config, value, run, problem: resolve("examples/new-harness/equation.json") };
}
test("CLI continuous/bounded strategies, paged history, audit and separate event files preserve a single JSON result and 0/2/4/5 exit codes", { timeout: 30000 }, () => {
  const { root, config, value, run, problem } = fixture(), events = join(root, "progress.jsonl");
  const completed = run(["research", "--problem-file", problem, "--config", config, "--events-file", events]);
  assert.equal(completed.code, 0, completed.value.error); assert.equal(completed.value.schemaVersion, 2); assert.equal(completed.value.execution, "continuous");
  const lines = readFileSync(events, "utf8").trim().split("\n").map(line => JSON.parse(line)); assert.ok(lines.length > 2); assert.ok(lines.some(event => event.type === "progress"));
  const page = run(["inspect", completed.value.directory, "--history-kind", "task", "--limit", "1"]); assert.equal(page.code, 0); assert.equal(page.value.records.length, 1); assert.ok(page.value.nextCursor);
  const next = run(["inspect", completed.value.directory, "--history-kind", "task", "--limit", "1", "--cursor", page.value.nextCursor]); assert.equal(next.value.stateVersion, page.value.stateVersion); assert.notDeepEqual(next.value.records, page.value.records);
  assert.equal(run(["inspect", completed.value.directory, "--audit"]).code, 0);
  const bounded = run(["research", "--problem-file", problem, "--config", config, "--execution", "bounded"]); assert.equal(bounded.code, 0); assert.equal(bounded.value.schemaVersion, 1);
  for (const args of [["research", "--execution", "forever"], ["solve", "--execution", "continuous"], ["inspect", completed.value.directory, "--limit", "129"], ["inspect", completed.value.directory, "--audit", "--control", "pause"]]) assert.equal(run(args).code, 2);
  const budget = defaultBudget(); budget.global.modelRequests = 0;
  const low = join(root, "low.json"); writeFileSync(low, JSON.stringify({ ...value, budget }));
  const waiting = run(["research", "--problem-file", problem, "--config", low]); assert.equal(waiting.code, 4); assert.equal(waiting.value.lifecycle, "awaiting_resource");
  assert.equal(run(["inspect", waiting.value.directory]).code, 0);
  const failed = run(["research", "--problem-file", problem, "--config", config], { ...process.env, MATH_MACHINE_PYTHON: join(root, "missing-python") }); assert.equal(failed.code, 5); assert.equal(failed.value.lifecycle, "failed");
  const badEvents = run(["research", "--problem-file", problem, "--config", config, "--events-file", events]); assert.equal(badEvents.code, 0); assert.match(badEvents.stderr, /events-file unavailable/); assert.equal(inspect(badEvents.value.directory).exportStatus.current, true);
});
for (const action of ["pause", "cancel"] as const) test(`actual CLI process accepts second-process ${action} and returns ${action === "pause" ? 3 : 130} without stdout progress noise`, { timeout: 20000 }, async () => {
  const { root, config, run, problem } = fixture(), input = JSON.parse(readFileSync(problem, "utf8")); input.goal.kind = "explore";
  const openProblem = join(root, "explore.json"), directory = join(root, "active"), events = join(root, "activity.jsonl"); writeFileSync(openProblem, JSON.stringify(input));
  const child = spawn(process.execPath, ["dist/src/cli/main.js", "research", "--problem-file", openProblem, "--config", config, "--directory", directory, "--events-file", events, "--json"], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = ""; child.stdout.on("data", data => { stdout += data; }); child.stderr.on("data", data => { stderr += data; }); const exit = once(child, "exit");
  try {
    let active = false;
    for (let i = 0; i < 500; i++) { try { const state = inspect(directory); if (state.schemaVersion === 2 && state.epochNumber > 0) { active = true; break; } } catch {} await delay(10); }
    assert.equal(active, true, stderr); const control = run(["inspect", directory, "--control", action]); assert.equal(control.code, 0, control.value.error); assert.equal(control.value.queued, true);
    const [code] = await exit; assert.equal(code, action === "pause" ? 3 : 130, stderr); assert.equal(stdout.trim().split("\n").length, 1); assert.equal(JSON.parse(stdout).lifecycle, action === "pause" ? "paused" : "cancelled");
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }
});
