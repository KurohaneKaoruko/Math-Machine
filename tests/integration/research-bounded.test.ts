import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { solve, singleSolve, research, demoDriverFactory, parseConfig } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";

test("solve rejects continuous before writes, while single baseline and explicit bounded research persist the actual finite policy", { timeout: 15000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-bounded-policy-")), config = parseConfig({ schemaVersion: 1, runRoot: root, provider: { mode: "mock" }, maxPlanningRounds: 1, execution: { mode: "continuous" } });
  const directory = join(root, "invalid"); await assert.rejects(solve({ directory, problem: equation, config, driverFactory: demoDriverFactory }), /requires research/); assert.equal(existsSync(directory), false);
  const single = await singleSolve({ directory: join(root, "single"), problem: equation, config, driverFactory: demoDriverFactory }); assert.equal(single.schemaVersion, 1); assert.equal(single.execution, "bounded"); assert.equal(single.config.execution.mode, "bounded"); assert.equal(single.maxPlanningRounds, 1); assert.equal(single.lifecycle, "completed");
  const bounded = await research({ directory: join(root, "bounded"), problem: equation, config, driverFactory: demoDriverFactory, execution: { mode: "bounded" } }); assert.equal(bounded.schemaVersion, 1); assert.equal(bounded.execution, "bounded"); assert.equal(bounded.config.execution.mode, "bounded"); assert.equal(bounded.maxPlanningRounds, 1); assert.equal(bounded.lifecycle, "completed");
});
