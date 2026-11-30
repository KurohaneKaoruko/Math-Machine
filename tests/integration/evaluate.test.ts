import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
test("evaluate CLI executes the versioned suite and saves independent judgments including unsupported denominator", { timeout: 60000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "mm-evaluate-")), config = join(root, "config.json");
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, runRoot: root, provider: { mode: "mock" }, maxPlanningRounds: 1, execution: { mode: "continuous" } }));
  const output = JSON.parse(execFileSync(process.execPath, ["dist/src/cli/main.js", "evaluate", "--suite", "core", "--config", config, "--compare-baseline", "--json"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
  assert.equal(output.metrics.correctlyResolvedRate.denominator, 12); assert.equal(output.rows.length, 12); assert.equal(output.metrics.inScopeResolvedRate.denominator, 11);
  assert.equal(output.rows.find((r: any) => r.fixtureId === "unsupported-general-proof").judgment.correctlyResolved, false);
  assert.equal(output.rows.find((r: any) => r.fixtureId === "prime-counterexample").judgment.foundCounterexample, true);
  assert.equal(JSON.parse(readFileSync(join(output.directory, "evaluation.json"), "utf8")).suite.sha256, output.suite.sha256); assert.match(output.origin, /mock/);
  assert.equal(output.comparison.pairs.length, 12); assert.equal(output.comparison.metrics.correctlyResolvedRate.denominator, 12);
  assert.ok(output.comparison.resourceDeltaMultiMinusSingle.modelRequests > 0);
  assert.equal(output.config.execution.mode, "bounded"); assert.equal(JSON.parse(readFileSync(join(output.directory, "requested-config.json"), "utf8")).execution.mode, "continuous");
  for (const pair of output.comparison.pairs) {
    assert.notEqual(pair.multiRunId, pair.singleRunId); const multi = JSON.parse(readFileSync(join(output.directory, "multi", pair.fixtureId, "result.json"), "utf8")), single = JSON.parse(readFileSync(join(output.directory, "single", pair.fixtureId, "result.json"), "utf8"));
    for (const key of ["inputDigest", "seed", "budget", "permissions", "config"]) assert.deepEqual(multi[key], single[key]);
    assert.equal(multi.execution, "bounded"); assert.equal(single.execution, "bounded"); assert.equal(multi.config.execution.mode, "bounded"); assert.equal(single.config.execution.mode, "bounded");
    assert.equal(new Set(single.roleSessions.map((s: any) => s.instanceId)).size, 1); assert.ok(single.roleSessions.every((s: any) => s.role === "solver"));
  }
});
