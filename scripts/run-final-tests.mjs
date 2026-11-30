import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
const args = process.argv.slice(2), resume = args.includes("--resume");
const root = resolve(args.find(a => a !== "--resume") ?? `artifacts/new-harness-demos/final-tests-${Date.now()}`);
const minimumNode = process.env.MATH_MACHINE_NODE24;
assert.ok(minimumNode && existsSync(minimumNode), "请通过 MATH_MACHINE_NODE24 指定实际 Node 24.0.0 解释器");
assert.ok(resume ? existsSync(join(root, "commands.json")) : !existsSync(root), "新运行请选择空目录；继续未完成验收时显式使用 --resume"); mkdirSync(root, { recursive: true, mode: 0o700 });
const commands = resume ? JSON.parse(readFileSync(join(root, "commands.json"), "utf8")) : [], environments = []; let cursor = 0;
function execute(node, args, directory) {
  const index = cursor++, saved = commands[index];
  if (saved) {
    assert.equal(saved.executable, node); assert.deepEqual(saved.args, args); assert.equal(saved.reportDirectory, directory); assert.equal(saved.status, 0, "失败命令不能被当成成功复用");
    return readFileSync(join(root, saved.stdout), "utf8");
  }
  const p = spawnSync(node, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, env: { ...process.env, MATH_MACHINE_TEST_REPORT_ROOT: directory } });
  writeFileSync(join(root, `${index}.stdout.log`), p.stdout ?? ""); writeFileSync(join(root, `${index}.stderr.log`), p.stderr ?? "");
  commands.push({ executable: node, args, cwd: process.cwd(), status: p.status, signal: p.signal, reportDirectory: directory, stdout: `${index}.stdout.log`, stderr: `${index}.stderr.log` });
  writeFileSync(join(root, "commands.json"), JSON.stringify(commands, null, 2) + "\n");
  assert.equal(p.status, 0, `${node}: ${p.error ?? ""}\n${p.stdout}\n${p.stderr}`); return p.stdout;
}
for (const [label, node] of [["current", process.execPath], ["minimum", minimumNode]]) {
  const directory = join(root, label); mkdirSync(directory, { recursive: true });
  const identity = JSON.parse(execute(node, ["--input-type=module", "-e", "console.log(JSON.stringify({node:process.versions.node,platform:process.platform,executable:process.execPath}))"], directory));
  assert.equal(identity.platform, "linux"); if (label === "minimum") assert.equal(identity.node, "24.0.0");
  for (const script of [["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"], ["scripts/export-schemas.mjs"], ["scripts/package-runtime.mjs"]]) execute(node, script, directory);
  const tiers = [];
  for (const tier of ["unit", "mock", "integration", "live"]) {
    execute(node, ["scripts/test-tier.mjs", tier], directory);
    const result = JSON.parse(readFileSync(join(directory, `${tier}.json`), "utf8"));
    assert.equal(result.fail, 0); assert.equal(result.status, 0);
    if (tier !== "live") { assert.ok(result.pass > 0); assert.equal(result.skipped, 0); }
    tiers.push(result);
  }
  environments.push({ label, ...identity, tiers });
  console.log(JSON.stringify({ label, node: identity.node, tiers: tiers.map(({ tier, pass, fail, skipped }) => ({ tier, pass, fail, skipped })) }));
}
writeFileSync(join(root, "test-acceptance.json"), JSON.stringify({ schemaVersion: 1, status: "verified", root, environments, commands, note: "Mock／故障层与 integration 部分重叠，不相加为独立测试；live skipped 不算通过。" }, null, 2) + "\n");
console.log(JSON.stringify({ root, status: "verified" }));
