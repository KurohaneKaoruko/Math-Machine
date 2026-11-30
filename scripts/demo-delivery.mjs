import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { mathFixtures } from "../dist/src/evaluation/suite.js";
import { judgeFixture } from "../dist/src/evaluation/oracle.js";
const root = resolve(process.argv[2] ?? `artifacts/new-harness-demos/delivery-${Date.now()}`);
assert.ok(!existsSync(root), "请选择新的交付样例目录"); mkdirSync(root, { recursive: true, mode: 0o700 });
const commands = [], cases = [];
function execute(args) {
  const p = spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const index = commands.length;
  writeFileSync(join(root, `${index}.stdout.log`), p.stdout ?? ""); writeFileSync(join(root, `${index}.stderr.log`), p.stderr ?? "");
  commands.push({ executable: process.execPath, args, cwd: process.cwd(), status: p.status, signal: p.signal, stdout: `${index}.stdout.log`, stderr: `${index}.stderr.log` });
  writeFileSync(join(root, "commands.json"), JSON.stringify(commands, null, 2) + "\n");
  assert.equal(p.status, 0, `${p.error ?? ""}\n${p.stdout}\n${p.stderr}`); return JSON.parse(p.stdout);
}
function audit(label, directory, expectedOutcome) {
  const summary = execute(["scripts/audit-run.mjs", directory]);
  const state = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, expectedOutcome);
  assert.ok(state.roleSessions.length >= 4); assert.ok(state.roleSessions.every(s => s.origin === "mock"));
  assert.ok(state.attempts.some(a => a.kind === "math_tool" && a.executionStatus === "succeeded"));
  assert.ok(state.evidence.length > 0 && summary.artifacts > 0); assert.match(readFileSync(join(directory, "report.md"), "utf8"), /来源：mock/);
  assert.ok(state.claims.every(c => c.verificationMethod !== "formal"));
  cases.push({ label, directory, runId: state.runId, mathematicalOutcome: state.mathematicalOutcome, origin: "mock_roles+real_math_worker", audit: summary });
  return state;
}
const config = JSON.parse(readFileSync("configs/harness.mock.json", "utf8")); config.runRoot = join(root, "runs");
const configPath = join(root, "config.json"); writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
for (const [label, command, fixtureId] of [["solve", "solve", "all-real-roots"], ["research", "research", "prime-counterexample"], ["counterexample", "solve", "prime-counterexample"]]) {
  const fixture = mathFixtures.find(f => f.id === fixtureId); assert.ok(fixture);
  const problem = structuredClone(fixture.problem);
  if (label === "research") { problem.searchRange = { start: 0, end: 39 }; problem.goal = { kind: "explore", statement: "研究有限样本是否支持无限素性猜想", obligations: [] }; }
  const file = join(root, `${label}.problem.json`), directory = join(root, label); writeFileSync(file, JSON.stringify(problem, null, 2) + "\n");
  execute(["dist/src/cli/main.js", command, "--problem-file", file, "--config", configPath, "--directory", directory, ...(command === "research" ? ["--execution", "bounded"] : []), "--json"]);
  const state = audit(label, directory, label === "solve" ? "established" : label === "research" ? "partial" : "refuted");
  if (label === "research") {
    assert.equal(state.acceptedClaimIds.length, 0); assert.deepEqual(new Set(state.claims.map(c => c.kind)), new Set(["observation", "conjecture", "open_question"]));
    assert.ok(state.claims.filter(c => c.kind === "observation").every(c => c.verificationMethod === "empirical"));
    assert.ok(state.researchEntries.every(e => e.nextSteps.length && e.boundaryExploration.length));
  } else { const judgment = judgeFixture(fixture, state); assert.equal(judgment.correctlyResolved, true); cases.at(-1).independentOracle = judgment; }
}
const recovery = execute(["scripts/demo-recovery.mjs", root]);
assert.equal(recovery.before.solveExecutions, 1); assert.equal(recovery.after.solveExecutions, 1); assert.equal(recovery.after.claims, 1);
audit("recovery", recovery.directory, "established");
const result = { schemaVersion: 1, status: "verified", root, origin: "mock_roles+real_math_worker", node: process.versions.node, cases, recovery, commands, limitations: ["所有模型响应均为显式 Mock，不作为真实模型质量证据。", "精确代数与独立反例复核在所述域内有效；没有执行形式化证明内核。", "research 的 0…39 素性观察不证明无限域断言；x=40 的反例另行实际重算。"] };
writeFileSync(join(root, "delivery.json"), JSON.stringify(result, null, 2) + "\n");
writeFileSync(join(root, "README.md"), `# 新实现交付样例\n\n来源：${result.origin}。${result.limitations.join("\n\n")}\n\n${cases.map(c => `- ${c.label}：\`${c.directory}\`；${c.mathematicalOutcome}；manifest／SQLite／事件链／证据图核验通过。`).join("\n")}\n\n实际命令、退出状态和日志见 commands.json；逐项结论覆盖和摘要核验见 delivery.json。恢复在工具提交后真实 SIGKILL，恢复前后 solve 执行数均为 1。\n`);
console.log(JSON.stringify({ root, status: result.status, cases: cases.map(({ label, mathematicalOutcome, runId, audit }) => ({ label, mathematicalOutcome, runId, artifacts: audit.artifacts })), recoverySolveExecutions: [recovery.before.solveExecutions, recovery.after.solveExecutions] }, null, 2));
