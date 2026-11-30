import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
const root = mkdtempSync("/tmp/opencode/mm-package-"), project = process.cwd(), full = process.argv.includes("--full"), commands = [];
function execute(command, args, cwd, env = process.env, expected = 0) {
  const p = spawnSync(command, args, { cwd, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }), index = commands.length;
  writeFileSync(join(root, `${index}.stdout.log`), p.stdout ?? ""); writeFileSync(join(root, `${index}.stderr.log`), p.stderr ?? "");
  commands.push({ command, args, cwd, status: p.status, signal: p.signal, stdout: `${index}.stdout.log`, stderr: `${index}.stderr.log` });
  writeFileSync(join(root, "commands.json"), JSON.stringify(commands, null, 2) + "\n");
  assert.equal(p.status, expected, `${command}: ${p.error ?? ""}\n${p.stdout}\n${p.stderr}`); return p.stdout;
}
const packed = JSON.parse(execute("npm", ["pack", "--json", "--pack-destination", root], project))[0];
assert.equal(packed.version, JSON.parse(readFileSync(join(project, "package.json"), "utf8")).version);
const files = new Set(packed.files.map(f => f.path));
for (const required of ["npm-shrinkwrap.json", "workers/math/worker.py", "workers/math/requirements.lock", "schemas/HarnessConfig.schema.json", "dist/src/api/index.js", "dist/src/cli/main.js"]) assert.ok(files.has(required), required);
for (const file of files) assert.ok(/^(?:dist\/src\/|workers\/math\/|schemas\/|configs\/harness\.mock\.json$|examples\/new-harness\/|docs\/|npm-shrinkwrap\.json$|package\.json$|README\.md$|LICENSE(?:\.[^/]+)?$)/.test(file), file);
const consumer = join(root, "consumer"); mkdirSync(consumer);
writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "isolated-math-machine-consumer", private: true, type: "module" }));
execute("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", join(root, packed.filename)], consumer);
const installed = join(consumer, "node_modules/math-machine"), cli = join(consumer, "node_modules/.bin/math-machine"), config = join(consumer, "config.json");
assert.equal(readFileSync(join(installed, "npm-shrinkwrap.json"), "utf8"), readFileSync(join(project, "package-lock.json"), "utf8"));
writeFileSync(config, JSON.stringify({ schemaVersion: 1, runRoot: join(consumer, "runs"), provider: { mode: "mock" } }));
const python = full ? join(root, "math-env/bin/python") : resolve(project, ".math-venv/bin/python");
if (full) {
  execute("python3", ["-m", "venv", join(root, "math-env")], consumer);
  execute(python, ["-m", "pip", "install", "--require-hashes", "-r", join(installed, "workers/math/requirements.lock")], consumer);
}
const env = { ...process.env, MATH_MACHINE_PYTHON: python };
function run(args, expected = 0) {
  return JSON.parse(execute(cli, [...args, "--json"], consumer, env, expected));
}
const problem = join(installed, "examples/new-harness/equation.json"), solved = run(["solve", "--problem-file", problem, "--config", config]);
assert.equal(solved.mathematicalOutcome, "established");
run(["research", "--problem-file", problem, "--config", config]);
assert.equal(run(["inspect", solved.directory]).exportStatus.current, true);
const waiting = run(["solve", "--problem-file", join(installed, "examples/new-harness/ambiguous.json"), "--config", config], 3);
assert.equal(run(["resume", waiting.directory, "--answers", join(installed, "examples/new-harness/answers.real.json")]).mathematicalOutcome, "established");
if (full) {
  assert.equal(run(["inspect", solved.directory, "--rebuild-exports"]).exportStatus.current, true);
  const evaluation = run(["evaluate", "--suite", "core", "--config", config, "--compare-baseline"]); assert.equal(evaluation.rows.length, 12); assert.equal(evaluation.comparison.pairs.length, 12);
}
writeFileSync(join(consumer, "api.mjs"), `import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs'; import { inspect, startSolve, parseConfig, demoDriverFactory } from 'math-machine'; const problem=JSON.parse(readFileSync(${JSON.stringify(problem)},'utf8')); const result=await startSolve({directory:${JSON.stringify(join(consumer, "api-run"))},problem,driverFactory:demoDriverFactory}).result; assert.equal(result.mathematicalOutcome,'established'); parseConfig({schemaVersion:1,runRoot:'./runs',provider:{mode:'mock'}}); assert.equal(inspect(${JSON.stringify(solved.directory)}).mathematicalOutcome,'established'); await assert.rejects(import('math-machine/dist/src/storage/store.js'), {code:'ERR_PACKAGE_PATH_NOT_EXPORTED'}); console.log('公共 API 导入与真实计算成功');`);
const apiOutput = execute(process.execPath, ["api.mjs"], consumer, env).trim();
const summary = { root, full, cleanMathEnvironment: full, python, node: process.versions.node, package: { filename: packed.filename, shasum: packed.shasum, files: packed.files.map(f => f.path) }, origin: "mock_roles+real_math_worker", commands, apiOutput };
writeFileSync(join(root, "acceptance.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify({ root, commandCount: commands.length, packageFiles: packed.files.length, apiOutput, origin: summary.origin }, null, 2));
