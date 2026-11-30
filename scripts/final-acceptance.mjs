import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, copyFileSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { judgeFixture } from "../dist/src/evaluation/oracle.js";
import { mathFixtures, suiteDigest } from "../dist/src/evaluation/suite.js";
import { metricsFor } from "../dist/src/evaluation/metrics.js";
import { HARNESS_VERSION } from "../dist/src/runtime/identity.js";
const args = process.argv.slice(2), resume = args.includes("--resume");
const [testRoot, deliveryRoot, evaluationRoot, packageRoot, liveRoot, output] = args.filter(p => p !== "--resume").map(p => resolve(p));
assert.ok(testRoot && deliveryRoot && evaluationRoot && packageRoot && liveRoot, "参数：测试报告目录 交付样例目录 评估目录 干净包消费者目录 live阻塞目录 [新的输出目录]");
const root = output ?? resolve(`artifacts/new-harness-demos/acceptance-${Date.now()}`);
for (const path of [join(testRoot, "test-acceptance.json"), join(deliveryRoot, "delivery.json"), join(evaluationRoot, "evaluation.json"), join(packageRoot, "acceptance.json"), join(liveRoot, "live-acceptance.json")]) assert.ok(existsSync(path), `缺少验收输入：${path}`);
assert.ok(resume ? existsSync(join(root, "commands.json")) : !existsSync(root), "请选择新目录；继续未完成的审计时显式使用 --resume"); mkdirSync(root, { recursive: true, mode: 0o700 });
const json = p => JSON.parse(readFileSync(p, "utf8"));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const save = (file, value) => writeFileSync(join(root, file), JSON.stringify(value, null, 2) + "\n");
const commands = resume ? json(join(root, "commands.json")) : []; let cursor = 0;
function execute(command, args) {
  const index = cursor++, saved = commands[index];
  if (saved) { assert.equal(saved.command, command); assert.deepEqual(saved.args, args); if (saved.status === 0) return json(join(root, saved.stdout)); }
  const p = spawnSync(command, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const prefix = saved ? `${index}.retry-${(saved.priorAttempts?.length ?? 0) + 1}` : `${index}`;
  writeFileSync(join(root, `${prefix}.stdout.log`), p.stdout ?? ""); writeFileSync(join(root, `${prefix}.stderr.log`), p.stderr ?? "");
  commands[index] = { command, args, cwd: process.cwd(), status: p.status, signal: p.signal, stdout: `${prefix}.stdout.log`, stderr: `${prefix}.stderr.log`, ...(saved ? { priorAttempts: [...(saved.priorAttempts ?? []), { status: saved.status, signal: saved.signal, stdout: saved.stdout, stderr: saved.stderr }] } : {}) }; save("commands.json", commands);
  assert.equal(p.status, 0, `${p.error ?? ""}\n${p.stdout}\n${p.stderr}`); return JSON.parse(p.stdout);
}
const tests = json(join(testRoot, "test-acceptance.json")); assert.equal(tests.status, "verified");
const environments = tests.environments.map(environment => {
  const passed = new Set();
  for (const tier of environment.tiers) {
    assert.equal(tier.status, 0); assert.equal(tier.fail, 0);
    const tap = readFileSync(join(tier.reportDirectory, `${tier.tier}.tap`), "utf8");
    assert.equal(Number(tap.match(/^# pass (\d+)$/m)?.[1]), tier.pass);
    for (const match of tap.matchAll(/^ok \d+ - (.+)$/gm)) if (!match[1].includes("# SKIP")) passed.add(match[1]);
    if (!tier.tier.startsWith("live")) { assert.equal(tier.skipped, 0); assert.ok(tier.pass > 0); }
  }
  assert.equal(environment.platform, "linux");
  return { ...environment, passedNames: passed };
});
assert.ok(environments.some(e => e.node === "24.0.0")); assert.ok(environments.some(e => e.label === "current"));
const delivered = json(join(deliveryRoot, "delivery.json")); assert.equal(delivered.status, "verified");
const audits = [];
for (const item of delivered.cases) {
  const audited = execute(process.execPath, ["scripts/audit-run.mjs", item.directory]);
  assert.ok(audited.roles.length && audited.roles.every(r => r.origin === "mock"));
  audits.push({ kind: item.label, directory: item.directory, ...audited });
}
assert.deepEqual(new Set(delivered.cases.map(c => c.label)), new Set(["solve", "research", "counterexample", "recovery"]));
assert.equal(delivered.recovery.before.solveExecutions, 1); assert.equal(delivered.recovery.after.solveExecutions, 1);
const evaluation = json(join(evaluationRoot, "evaluation.json"));
assert.equal(evaluation.suite.sha256, suiteDigest()); assert.equal(evaluation.rows.length, mathFixtures.length); assert.ok(evaluation.comparison);
for (const rows of [evaluation.rows, evaluation.comparison.rows]) for (const row of rows) {
  const fixture = mathFixtures.find(f => f.id === row.fixtureId); assert.ok(fixture); assert.notEqual(row.resourceAccountingComplete, false);
  const audited = execute(process.execPath, ["scripts/audit-run.mjs", row.directory]); audits.push({ kind: "evaluation", directory: row.directory, ...audited });
  const state = json(join(row.directory, "result.json")); assert.deepEqual(row.judgment, judgeFixture(fixture, state));
  assert.ok(state.roleSessions.every(s => s.origin === "mock"));
}
assert.deepEqual(evaluation.metrics, metricsFor(evaluation.rows)); assert.deepEqual(evaluation.comparison.metrics, metricsFor(evaluation.comparison.rows));
assert.equal(evaluation.metrics.correctlyResolvedRate.denominator, 12); assert.equal(evaluation.metrics.inScopeResolvedRate.denominator, 11);
const consumer = json(join(packageRoot, "acceptance.json")); assert.equal(consumer.full, true); assert.equal(consumer.cleanMathEnvironment, true);
mkdirSync(join(root, "clean-package"), { recursive: true });
for (const name of ["acceptance.json", "commands.json", ...consumer.commands.flatMap(c => [c.stdout, c.stderr])]) copyFileSync(join(packageRoot, name), join(root, "clean-package", name));
for (const name of ["solve", "research", "resume", "inspect", "evaluate"]) assert.ok(consumer.commands.some(c => c.args.includes(name) && c.status === 0));
const live = json(join(liveRoot, "live-acceptance.json")); assert.equal(live.liveValidated, false); assert.equal(live.status, "blocked");
const retiredPaths = ["src/math_harness", "src/math_machine.egg-info", "src/math_research_harness.egg-info", "pi-runtime", "build", "tests/__pycache__", ".pytest_cache", "pyproject.toml", "examples/artifacts", "examples/pi-artifacts", "examples/HISTORICAL.md", "examples/PI-RUNS.md", "examples/RUNS.md", "examples/recorded-evaluation.json", "examples/recorded-evaluation.md", "examples/pi-recorded-evaluation.json", "examples/pi-recorded-evaluation.md", "artifacts/rebuild-pi-math-agent-harness"];
for (const path of retiredPaths) assert.ok(!existsSync(path), `Retired implementation residue: ${path}`);
const releaseVersion = json("package.json").version;
assert.equal(HARNESS_VERSION, releaseVersion);
for (const path of ["package-lock.json", "npm-shrinkwrap.json"]) { const lock = json(path); assert.equal(lock.version, releaseVersion); assert.equal(lock.packages[""].version, releaseVersion); }
const referencePaths = walk("src").filter(p => p.endsWith(".ts")).concat(walk("workers").filter(p => p.endsWith(".py")));
const legacyMatches = referencePaths.flatMap(path => readFileSync(path, "utf8").split("\n").flatMap((line, i) => /math_harness|pi-runtime|MATH_MACHINE_PI|MATH_HARNESS_RUNTIME|PI_RUNTIME_PATH/.test(line) ? [{ path, line: i + 1, text: line }] : []));
assert.equal(legacyMatches.length, 0); save("reference-scan.json", { sourceCount: referencePaths.length, legacyMatches });
const layout = { releaseVersion, retiredPathsChecked: retiredPaths, sourceCount: referencePaths.length, legacyMatches };
save("implementation-layout.json", layout);
const validation = execute("openspec", ["validate", "rebuild-pi-math-agent-harness", "--strict", "--json"]);
assert.equal(validation.summary.totals.failed, 0); save("openspec-validation.json", validation);
const map = json("evaluation/scenario-map.json"), specifications = [];
for (const directory of readdirSync("openspec/changes/rebuild-pi-math-agent-harness/specs").sort()) {
  const path = `openspec/changes/rebuild-pi-math-agent-harness/specs/${directory}/spec.md`, text = readFileSync(path, "utf8"), requirements = [];
  for (const section of text.split(/^### Requirement: /m).slice(1)) {
    const requirement = section.split("\n")[0], scenarios = [];
    for (const match of section.matchAll(/^#### Scenario: (.+)$/gm)) {
      const title = match[1], target = map[title]; assert.ok(target, title);
      let evidence, status = "verified_offline";
      if (target.startsWith("tests/")) {
        const names = [...readFileSync(target, "utf8").matchAll(/\btest\(\s*("(?:[^"\\]|\\.)*")/g)].map(m => JSON.parse(m[1])); assert.ok(names.length, target);
        for (const environment of environments) {
          assert.ok(environment.tiers.some(tier => tier.files.includes(`dist/${target.replace(/\.ts$/, ".js")}`)), `${target} 未在 ${environment.label} 执行`);
          for (const name of names) assert.ok(environment.passedNames.has(name), `${environment.label} 缺少成功测试：${name}`);
        }
        evidence = { source: target, tests: names, environments: environments.map(e => e.node), reports: testRoot };
      } else if (title === "A live provider completes a tool cycle") { status = "blocked_live"; evidence = { record: join(liveRoot, "live-acceptance.json"), reason: live.reason, actualProviderRequests: 0 }; }
      else if (title === "No live model credential is present") evidence = { record: join(liveRoot, "live-acceptance.json"), tests: environments.map(e => e.tiers.find(t => t.tier === "live")) };
      else if (title === "Compare a multi agent run with its baseline") evidence = { record: join(evaluationRoot, "evaluation.json"), pairs: evaluation.comparison.pairs.length, origin: evaluation.origin };
      else if (title === "A clean checkout follows the documented quickstart") evidence = { record: join(root, "clean-package/acceptance.json"), commands: consumer.commands.length, cleanMathEnvironment: true };
      else if (title === "Cleanup removes retired implementation and stale outputs") evidence = { layout: "implementation-layout.json", referenceScan: "reference-scan.json" };
      else throw new Error(`尚未核验显式验收项：${title}`);
      scenarios.push({ title, status, evidence });
    }
    assert.ok(scenarios.length); requirements.push({ requirement, status: scenarios.some(s => s.status === "blocked_live") ? "offline_verified_live_blocked" : "verified_offline", scenarios });
  }
  specifications.push({ capability: directory, path, sha256: sha(readFileSync(path)), requirements });
}
assert.equal(specifications.length, 8);
const allScenarios = specifications.flatMap(s => s.requirements.flatMap(r => r.scenarios));
const sourcePaths = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "tsconfig.json", "README.md", ...["src", "workers", "tests", "scripts", "docs", "schemas", "configs", "evaluation", "examples/new-harness"].flatMap(walk)].filter(p => /\.(?:ts|mjs|json|py|md|lock)$/.test(p) && !p.includes("__pycache__")).sort();
const sourceDigests = Object.fromEntries(sourcePaths.map(path => [path, sha(readFileSync(path))])); save("source-sha256.json", sourceDigests);
const result = { schemaVersion: 1, status: "offline_acceptance_verified_live_blocked", root, sourceTreeSha256: sha(JSON.stringify(sourceDigests)), specifications, scenarioCounts: { total: allScenarios.length, verifiedOffline: allScenarios.filter(s => s.status === "verified_offline").length, blockedLive: allScenarios.filter(s => s.status === "blocked_live").length }, tests: { root: testRoot, environments: tests.environments }, cleanPackage: { root: packageRoot, commands: consumer.commands.length, evidence: "clean-package/acceptance.json" }, delivery: { root: deliveryRoot, cases: delivered.cases.map(c => ({ label: c.label, mathematicalOutcome: c.mathematicalOutcome, directory: c.directory })) }, evaluation: { root: evaluationRoot, origin: evaluation.origin, suite: evaluation.suite, multi: evaluation.metrics, single: evaluation.comparison.metrics }, live, layout, openspec: validation.summary, auditedRunCount: audits.length, limitations: ["所有模型质量评估仍为 Mock／脚本化响应，loopback 只是本地传输测试；没有真实模型成功证据。", "实际执行 Pi、SymPy worker、Linux 资源限制、SQLite／锁、真实取消／SIGKILL 和 CLI，不等于形式化数学证明。", "一般文字证明、文献与证明助理后端未交付；按设计如实保留缺口或返回不可用。", "单次固定小套件和同预算 Mock 对照不证明多 Agent 质量或成本优势。", "资源限制不是敌意代码的网络／文件隔离；账单未知不按零收费处理。"] };
save("run-audits.json", audits); save("acceptance.json", result);
writeFileSync(join(root, "acceptance.md"), `# 综合交付验收

版本：${releaseVersion}。状态：${result.status}。不是“全部真实模型与形式化能力均已验证”。

## 环境与测试

${tests.environments.map(e => `- Linux、Node ${e.node}：${e.tiers.map(t => `${t.tier} ${t.pass} pass／${t.fail} fail／${t.skipped} skipped`).join("；")}。`).join("\n")}

Mock／故障层与 integration 有重叠，不相加为独立测试。

## 八项能力的逐场景核对

${specifications.map(s => `### ${s.capability}\n\n${s.requirements.map(r => `- ${r.requirement}：${r.status}；${r.scenarios.map(c => `${c.title} [${c.status}]`).join("；")}。`).join("\n")}`).join("\n\n")}

## 实际产物

- 干净 npm 安装＋新数学虚拟环境：${packageRoot}，${consumer.commands.length} 条实际命令／退出状态／日志复制到 clean-package/。
- 四种完整交付样例：${deliveryRoot}；求解、有限观察研究、有效反例及 SIGKILL 恢复。
- 固定套件成对评估：${evaluationRoot}；${evaluation.origin}；多 Agent 与单 Agent 的正确解决数分别为 ${evaluation.metrics.correctlyResolvedRate.numerator}/12、${evaluation.comparison.metrics.correctlyResolvedRate.numerator}/12。
- 已逐一核验 ${audits.length} 个运行的 SQLite／事件链／manifest／导出摘要／证据图，见 run-audits.json。
- 发布身份与锁文件均为 ${releaseVersion}；${retiredPaths.length} 个退役路径已确认不存在，当前运行源码无旧入口引用，见 implementation-layout.json。
- OpenSpec 严格校验：${validation.summary.totals.passed} 通过，${validation.summary.totals.failed} 失败。

## 阻塞与边界

${result.limitations.map(l => `- ${l}`).join("\n")}

live 阻塞原因：${live.reason}。操作指引：\`${live.nextCommand}\`；价格／账户模型／硬费用与时间预算需由部署者明确提供，不得用 Mock 代替真实验收。

## 复现

\`npm ci\` → 按 README 建立锁定数学环境 → \`npm run build\` → \`npm test\` → \`node scripts/demo-delivery.mjs\` → \`node scripts/demo-evaluation.mjs\` → \`node scripts/check-package.mjs --full\`。最低 Node：设置 MATH_MACHINE_NODE24 后运行 \`node scripts/run-final-tests.mjs\`。完整路径／命令／状态在本目录 JSON；未知或未执行项不标为成功。
`);
console.log(JSON.stringify({ root, status: result.status, scenarioCounts: result.scenarioCounts, auditedRunCount: audits.length, sourceTreeSha256: result.sourceTreeSha256 }, null, 2));
function walk(path) { return existsSync(path) ? readdirSync(path, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(path, e.name)) : e.isFile() ? [join(path, e.name)] : []) : []; }
