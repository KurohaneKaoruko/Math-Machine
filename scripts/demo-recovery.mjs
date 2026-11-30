import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { solve, resume, demoDriverFactory } from "../dist/src/api/index.js";
import { inspectRun } from "../dist/src/runtime/control-channel.js";
import { consumed } from "../dist/src/runtime/budget.js";
if (process.argv[2] === "--child") {
  await solve({ directory: process.argv[3], problem: JSON.parse(readFileSync(new URL("../examples/new-harness/equation.json", import.meta.url), "utf8")), driverFactory: demoDriverFactory });
} else {
  const root = resolve(process.argv[2] ?? "artifacts/new-harness-demos"); mkdirSync(root, { recursive: true });
  const directory = join(root, `recovery-${Date.now()}`);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--child", directory], { env: { ...process.env, NODE_ENV: "test", MATH_MACHINE_TEST_FAULT: "tool_committed" }, stdio: "inherit" });
  const signal = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", (_code, signal) => resolve(signal)); });
  assert.equal(signal, "SIGKILL");
  const before = inspectRun(directory), state = await resume({ directory, driverFactory: demoDriverFactory });
  const solves = s => s.attempts.filter(a => a.kind === "math_tool" && a.parameters.operation === "solve").length;
  assert.equal(solves(state), solves(before)); assert.equal(state.claims.length, 1); assert.equal(state.mathematicalOutcome, "established");
  for (const ref of before.artifacts) assert.ok(state.artifacts.some(a => a.sha256 === ref.sha256));
  const summary = { directory, origin: "mock_roles+real_math_worker", interruption: "SIGKILL after tool commit", before: { stateVersion: before.stateVersion, tasks: before.tasks.length, usage: consumed(before), artifactDigests: before.artifacts.map(a => a.sha256), solveExecutions: solves(before) }, after: { stateVersion: state.stateVersion, tasks: state.tasks.length, usage: consumed(state), solveExecutions: solves(state), claims: state.claims.length, lifecycle: state.lifecycle, mathematicalOutcome: state.mathematicalOutcome } };
  writeFileSync(join(directory, "recovery-comparison.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
}
