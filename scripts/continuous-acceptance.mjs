import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { sourceVersion } from "./source-version.mjs";

const [testRoot, packageRoot, root] = process.argv.slice(2).map(path => resolve(path));
assert.ok(testRoot && packageRoot && root, "参数：双 Node 测试收据目录 干净安装包收据目录 新的输出目录");
assert.ok(!existsSync(root), "请选择不存在的验收目录");
const json = path => JSON.parse(readFileSync(path, "utf8")), source = sourceVersion();
const tests = json(join(testRoot, "test-acceptance.json")), consumer = json(join(packageRoot, "acceptance.json"));
assert.equal(tests.status, "verified"); assert.equal(tests.sourceTreeSha256, source.sha256); assert.equal(consumer.sourceTreeSha256, source.sha256);
assert.equal(consumer.full, true); assert.equal(consumer.cleanMathEnvironment, true); assert.equal(consumer.package.credentialAndLocalPathMatches, 0); assert.equal(consumer.liveRequests, 0);
mkdirSync(root, { recursive: true, mode: 0o700 });
const save = (name, value) => writeFileSync(join(root, name), JSON.stringify(value, null, 2) + "\n");
save("source-sha256.json", source);
const environments = tests.environments.map(environment => {
  const passed = new Set(), skipped = new Set();
  for (const tier of environment.tiers) {
    assert.equal(tier.fail, 0); assert.equal(tier.status, 0); assert.equal(tier.sourceTreeSha256, source.sha256); assert.equal(tier.node, `v${environment.node}`);
    const tap = readFileSync(join(tier.reportDirectory, `${tier.tier}.tap`), "utf8");
    for (const match of tap.matchAll(/^ok \d+ - (.+)$/gm)) (match[1].includes(" # SKIP") ? skipped : passed).add(match[1].split(" # SKIP")[0]);
    assert.equal(Number(tap.match(/^# pass (\d+)$/m)?.[1]), tier.pass);
    if (tier.tier.startsWith("live")) { assert.equal(tier.pass, 0); assert.ok(tier.skipped > 0); }
    else { assert.equal(tier.skipped, 0); assert.ok(tier.pass > 0); }
  }
  assert.equal(environment.platform, "linux");
  return { ...environment, passed, skipped };
});
assert.ok(environments.some(environment => environment.node === "24.0.0")); assert.ok(environments.some(environment => environment.label === "current"));
const map = json("evaluation/scenario-map.json"), specifications = [], crashPoints = ["research_epoch_opened", "research_epoch_closed", "model_intent", "tool_intent", "tool_committed", "research_note_committed", "validity_generation_committed", "research_grant_committed"];
function namesFor(target) {
  const names = [...readFileSync(target, "utf8").matchAll(/\btest\(\s*("(?:[^"\\]|\\.)*")/g)].map(match => JSON.parse(match[1]));
  if (target === "tests/integration/research-crash.test.ts") return crashPoints.map(point => `actual SIGKILL at ${point} preserves the original committed cursor, accounting and audit trail`);
  assert.ok(names.length, `测试必须有可核对名称：${target}`); return names;
}
for (const capability of readdirSync("openspec/changes/enable-continuous-math-research/specs").sort()) {
  const path = `openspec/changes/enable-continuous-math-research/specs/${capability}/spec.md`, text = readFileSync(path, "utf8"), requirements = [];
  for (const section of text.split(/^### Requirement: /m).slice(1)) {
    const requirement = section.split("\n")[0], scenarios = [];
    for (const match of section.matchAll(/^#### Scenario: (.+)$/gm)) {
      const title = match[1], target = map[title]; assert.ok(target && existsSync(target) && !target.startsWith("计划:"), title);
      const names = namesFor(target), live = target.startsWith("tests/live/");
      for (const environment of environments) {
        assert.ok(environment.tiers.some(tier => tier.files.includes(`dist/${target.replace(/\.ts$/, ".js")}`)), `${environment.label} 未选择 ${target}`);
        for (const name of names) assert.ok((live ? environment.skipped : environment.passed).has(name), `${environment.label} 缺少${live ? "明确未运行" : "成功"}记录：${name}`);
      }
      if (live) for (const environment of environments) assert.ok(environment.passed.has("continuous live acceptance cannot infer paid authorization from credentials, continuous mode or an unrelated live opt-in"));
      scenarios.push({ title, status: live ? "zero_request_gate_verified_live_not_run" : "verified_offline", evidence: { source: target, tests: names, environments: environments.map(environment => environment.node), testRoot }, ...(live ? { actualProviderRequests: 0, limitation: "在线研究未执行；单元前置检查通过与 live 明确 skipped 不能证明真实模型质量" } : {}) });
    }
    assert.ok(scenarios.length); requirements.push({ requirement, scenarios });
  }
  specifications.push({ capability, path, sha256: createHash("sha256").update(text).digest("hex"), requirements });
}
assert.equal(specifications.length, 6);
const scenarios = specifications.flatMap(spec => spec.requirements.flatMap(requirement => requirement.scenarios)); assert.equal(scenarios.length, 47);
const endurance = [];
for (const environment of environments) {
  const tier = environment.tiers.find(tier => tier.tier === "endurance"); assert.ok(tier);
  const tap = readFileSync(join(tier.reportDirectory, "endurance.tap"), "utf8");
  const receipts = tap.split("\n").filter(line => /^(?:# )?\{"receipt":/.test(line)).map(line => json(JSON.parse(line.replace(/^# /, "")).receipt));
  assert.equal(receipts.length, 2);
  const epochs = receipts.find(receipt => receipt.epochs === 100), growth = receipts.find(receipt => receipt.seedHistoryRecords === 10000); assert.ok(epochs && growth);
  assert.equal(epochs.virtualTime, false); assert.equal(epochs.distinctExperiments, 99); assert.equal(epochs.liveRequests, 0); assert.equal(epochs.boundaries.length, 100);
  assert.equal(growth.subsequentChanges, 1000); assert.equal(growth.virtualTime, false); assert.equal(growth.liveRequests, 0); assert.ok(growth.paged >= 10000); assert.equal(growth.samples.length, 1000);
  for (const [label, receipt] of [["epochs", epochs], ["growth", growth]]) save(`${environment.label}-${label}.json`, receipt);
  endurance.push({ environment: environment.node, epochs: { receipt: `${environment.label}-epochs.json`, count: epochs.epochs, actualDurationMs: epochs.actualDurationMs, requests: epochs.usage.modelRequests, maxPiRequestContextBytes: epochs.maxPiRequestContextBytes, maxRssBytes: epochs.maxRssBytes }, growth: { receipt: `${environment.label}-growth.json`, records: growth.retainedRecords, revisions: growth.historicalRevisions, actualDurationMs: growth.actualDurationMs, maxRows: growth.maxRows, maxSerializedBytes: growth.maxSerializedBytes, maxProjectedInputBytes: growth.maxProjectedInputBytes, actualPiRequestBytes: growth.actualPiRequestBytes, rssBytes: growth.rssBytes } });
}
const runDirectories = new Set();
for (const command of consumer.commands) {
  if (!command.stdout) continue;
  try { const value = json(join(packageRoot, command.stdout)); if (value?.directory && value?.runId && [1, 2].includes(value.schemaVersion)) runDirectories.add(value.directory); } catch {}
}
assert.ok(runDirectories.size >= 4);
const audits = [];
for (const directory of runDirectories) {
  const result = spawnSync(process.execPath, ["scripts/audit-run.mjs", directory], { encoding: "utf8", timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr); audits.push({ directory, ...JSON.parse(result.stdout) });
}
assert.ok(audits.some(audit => audit.schemaVersion === 1)); assert.ok(audits.some(audit => audit.schemaVersion === 2)); save("run-audits.json", audits);
const result = { schemaVersion: 2, status: "offline_acceptance_verified_live_not_run", version: json("package.json").version, root, sourceTreeSha256: source.sha256, specifications, scenarioCounts: { total: scenarios.length, verifiedOffline: scenarios.filter(scenario => scenario.status === "verified_offline").length, zeroRequestGateVerifiedLiveNotRun: scenarios.filter(scenario => scenario.status !== "verified_offline").length }, tests: { root: testRoot, environments: tests.environments, overlaps: "Mock 故障层是 integration 的子集，不相加为独立测试" }, recoveryFaultMatrix: crashPoints.map(point => ({ point, actualSignal: "SIGKILL", tests: namesFor("tests/integration/research-crash.test.ts").filter(name => name.includes(`at ${point} `)), verifiedEnvironments: environments.map(environment => environment.node) })), endurance, cleanPackage: { root: packageRoot, commandCount: consumer.commands.length, fileCount: consumer.package.files.length, localPathOrCredentialMatches: consumer.package.credentialAndLocalPathMatches, sourceTreeSha256: consumer.sourceTreeSha256, origin: consumer.origin }, auditedRunCount: audits.length, live: { status: "not_run", actualProviderRequests: 0 }, wallclock: { status: "not_run", minimumDurationMs: 1800000, shortSelfTestIsNotEndurance: true }, limitations: ["全部角色质量证据为 Mock／脚本化；晚期精确答案由测试脚本指定", "实际 Pi、SymPy、Linux 限制、SQLite、CLI 和 SIGKILL 不等于模型自主发现或形式化证明", "历史／账本增长为合成负载，记录行数是应用加载记录而非 SQLite 内部虚拟机步数；RSS 只作测量", "完整 30 分钟真实墙钟运行及付费真实模型研究均未执行", "未知远端消耗必须保留预留；Mock 成本为零不代表在线费用为零"] };
assert.equal(result.version, "0.1.0"); assert.equal(sourceVersion().sha256, source.sha256); save("acceptance.json", result);
writeFileSync(join(root, "acceptance.md"), `# 持续数学研究验收\n\n版本：${result.version}。源码摘要：\`${source.sha256}\`。状态：${result.status}。\n\n## 测试\n\n${tests.environments.map(environment => `- Node ${environment.node}：${environment.tiers.map(tier => `${tier.tier} ${tier.pass} pass／${tier.fail} fail／${tier.skipped} skipped`).join("；")}。`).join("\n")}\n\nMock 与 integration 重叠，不相加计数。\n\n## 六份规格与场景\n\n${specifications.map(spec => `- ${spec.capability}：${spec.requirements.length} 项需求，${spec.requirements.flatMap(requirement => requirement.scenarios).length} 个场景；名称、测试、来源与环境详见 acceptance.json。`).join("\n")}\n\n共 47 个场景；46 项离线工程验收，1 项无授权零请求门禁／live 明确未运行。真实 SIGKILL 八个提交边界、schema 1／2 及干净安装包分别核对。\n\n## 耐久与增长\n\n${endurance.map(item => `- Node ${item.environment}：${item.epochs.count} 周期实际 ${Math.round(item.epochs.actualDurationMs)}ms；${item.growth.records} 条保留记录，1000 次后续变更；输入／读取／字节／RSS 详见 ${item.environment === "24.0.0" ? "minimum" : "current"}-growth.json。`).join("\n")}\n\n安装包：${consumer.commands.length} 条实际命令，${consumer.package.files.length} 个文件；本地路径／疑似凭据扫描零匹配。重新审计 ${audits.length} 个 schema 1／2 运行。\n\n## 未执行与适用边界\n\n${result.limitations.map(limitation => `- ${limitation}`).join("\n")}\n\n## 复现\n\n\`MATH_MACHINE_NODE24=/absolute/node24/bin/node node scripts/run-final-tests.mjs <新测试目录>\`；\`node scripts/check-package.mjs --full\`；\`node scripts/continuous-acceptance.mjs <测试目录> <包验收目录> <新输出目录>\`。所有输入必须与当前执行源码摘要一致。\n`);
console.log(JSON.stringify({ root, status: result.status, sourceTreeSha256: source.sha256, scenarioCounts: result.scenarioCounts, auditedRunCount: audits.length }, null, 2));
