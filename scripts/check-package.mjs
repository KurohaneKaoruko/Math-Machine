import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { sourceVersion } from "./source-version.mjs";
const root = mkdtempSync("/tmp/opencode/mm-package-"), project = process.cwd(), full = process.argv.includes("--full"), commands = [];
const source = sourceVersion();
function execute(command, args, cwd, env = process.env, expected = 0) {
  const p = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 180000, maxBuffer: 32 * 1024 * 1024 }), index = commands.length;
  writeFileSync(join(root, `${index}.stdout.log`), p.stdout ?? ""); writeFileSync(join(root, `${index}.stderr.log`), p.stderr ?? "");
  commands.push({ command, args, cwd, status: p.status, signal: p.signal, stdout: `${index}.stdout.log`, stderr: `${index}.stderr.log` });
  writeFileSync(join(root, "commands.json"), JSON.stringify(commands, null, 2) + "\n");
  assert.equal(p.status, expected, `${command}: ${p.error ?? ""}\n${p.stdout}\n${p.stderr}`); return p.stdout;
}
const packed = JSON.parse(execute("npm", ["pack", "--json", "--pack-destination", root], project))[0];
assert.equal(packed.version, JSON.parse(readFileSync(join(project, "package.json"), "utf8")).version);
const files = new Set(packed.files.map(f => f.path));
for (const required of ["npm-shrinkwrap.json", "workers/math/worker.py", "workers/math/requirements.lock", "schemas/HarnessConfig.schema.json", "schemas/ResearchSnapshot.schema.json", "schemas/ResearchHead.schema.json", "schemas/ResourceGrant.schema.json", "schemas/ResearchExecution.schema.json", "dist/src/api/index.js", "dist/src/api/index.d.ts", "dist/src/cli/main.js", "dist/src/web/server.js", "dist/src/web/public/index.html", "dist/src/web/public/style.css", "dist/src/web/public/app.js", "configs/harness.continuous.mock.json", "examples/new-harness/continuous.mjs"]) assert.ok(files.has(required), required);
for (const required of ["message-format.js", "vendor/marked.js", "vendor/marked-LICENSE.md", "vendor/katex.js", "vendor/katex.min.css", "vendor/katex-LICENSE.txt", "vendor/fonts/KaTeX_Main-Regular.woff2"]) assert.ok(files.has(`dist/src/web/public/${required}`), required);
for (const file of files) assert.ok(/^(?:dist\/src\/|workers\/math\/|schemas\/|configs\/harness\.(?:continuous\.)?mock\.json$|examples\/new-harness\/|docs\/|npm-shrinkwrap\.json$|package\.json$|README\.md$|LICENSE(?:\.[^/]+)?$)/.test(file), file);
const consumer = join(root, "consumer"); mkdirSync(consumer);
writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "isolated-math-machine-consumer", private: true, type: "module" }));
execute("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", join(root, packed.filename)], consumer);
const installed = join(consumer, "node_modules/math-machine"), cli = join(consumer, "node_modules/.bin/math-machine"), config = join(consumer, "config.json");
for (const file of files) {
  assert.ok(!/(?:^|\/)(?:node_modules|\.git|\.math-venv|tests|artifacts|runs|__pycache__)(?:\/|$)|(?:^|\/)\.env(?:\.|$)|\.(?:pem|key|sqlite|pyc)$/.test(file), `包中出现非发布路径：${file}`);
  assert.ok(!/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}|\bghp_[A-Za-z0-9]{30,}/.test(readFileSync(join(installed, file), "utf8")), `包中发现疑似凭据；不回显内容：${file}`);
}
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
const continuous = run(["research", "--problem-file", problem, "--config", config]); assert.equal(continuous.schemaVersion, 2); assert.equal(continuous.lifecycle, "completed");
const history = run(["inspect", continuous.directory, "--history-kind", "task", "--limit", "1"]); assert.equal(history.records.length, 1); assert.ok(history.nextCursor);
assert.equal(run(["inspect", continuous.directory, "--audit"]).schemaVersion, 2);
assert.equal(run(["inspect", solved.directory]).exportStatus.current, true);
const waiting = run(["solve", "--problem-file", join(installed, "examples/new-harness/ambiguous.json"), "--config", config], 3);
assert.equal(run(["resume", waiting.directory, "--answers", join(installed, "examples/new-harness/answers.real.json")]).mathematicalOutcome, "established");
const unlimited = { planningRounds: null, modelRequests: null, toolExecutions: null, tokens: null, timeMs: null, costUsd: null }, grantConfig = join(consumer, "grant-config.json");
const budget = { global: { ...unlimited, modelRequests: 0 }, branch: unlimited };
writeFileSync(grantConfig, JSON.stringify({ schemaVersion: 1, runRoot: join(consumer, "runs"), provider: { mode: "mock" }, execution: { mode: "continuous" }, budget }));
const resourceWait = run(["research", "--problem-file", problem, "--config", grantConfig], 4); assert.equal(resourceWait.lifecycle, "awaiting_resource");
assert.equal(run(["inspect", resourceWait.directory, "--control", "pause"]).lifecycle, "paused");
const grantPath = join(consumer, "grant.json"); writeFileSync(grantPath, JSON.stringify({ schemaVersion: 1, grantId: "installed-consumer-grant", expectedVersion: 0, runId: resourceWait.runId, budget: { ...budget, global: { ...unlimited, modelRequests: 40 } } }));
const granted = run(["resume", resourceWait.directory, "--resource-grant", grantPath]); assert.equal(granted.runId, resourceWait.runId); assert.equal(granted.authorizationVersion, 1); assert.equal(granted.mathematicalOutcome, "established"); assert.ok(granted.usage.global.planningRounds >= resourceWait.usage.global.planningRounds);
assert.equal(run(["inspect", granted.directory, "--audit"]).schemaVersion, 2);
if (full) {
  assert.equal(run(["inspect", solved.directory, "--rebuild-exports"]).exportStatus.current, true);
  const evaluation = run(["evaluate", "--suite", "core", "--config", config, "--compare-baseline"]); assert.equal(evaluation.rows.length, 12); assert.equal(evaluation.comparison.pairs.length, 12);
}
writeFileSync(join(consumer, "api.mjs"), `import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs'; import { inspect, startSolve, parseConfig, demoDriverFactory } from 'math-machine'; const problem=JSON.parse(readFileSync(${JSON.stringify(problem)},'utf8')); const result=await startSolve({directory:${JSON.stringify(join(consumer, "api-run"))},problem,driverFactory:demoDriverFactory}).result; assert.equal(result.mathematicalOutcome,'established'); parseConfig({schemaVersion:1,runRoot:'./runs',provider:{mode:'mock'}}); assert.equal(inspect(${JSON.stringify(solved.directory)}).mathematicalOutcome,'established'); await assert.rejects(import('math-machine/dist/src/storage/store.js'), {code:'ERR_PACKAGE_PATH_NOT_EXPORTED'}); console.log('公共 API 导入与真实计算成功');`);
const apiOutput = execute(process.execPath, ["api.mjs"], consumer, env).trim();
writeFileSync(join(consumer, "continuous-api.mjs"), `import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { startResearch, startResume, inspect, readHistory, readConfiguration, demoDriverFactory, parseConfig } from 'math-machine';
const problem=JSON.parse(readFileSync(${JSON.stringify(problem)},'utf8')), directory=${JSON.stringify(join(consumer, "continuous-api-run"))};
const handle=startResearch({directory,problem,driverFactory:demoDriverFactory});
let stopped=false;const off=handle.subscribe(event=>{if(!stopped&&event.type==='role_started'){stopped=true;assert.equal(handle.snapshot().schemaVersion,2);handle.pause();}});
const paused=await handle.result;off();assert.equal(paused.schemaVersion,2);assert.equal(paused.lifecycle,'paused');assert.equal(inspect(directory).exportStatus.current,true);assert.equal(readConfiguration(directory).execution.mode,'continuous');
const done=await startResume({directory,driverFactory:demoDriverFactory}).result;assert.equal(done.schemaVersion,2);assert.equal(done.lifecycle,'completed');assert.equal(done.runId,paused.runId);assert.equal(done.mathematicalOutcome,'established');assert.ok(done.usage.global.modelRequests>=paused.usage.global.modelRequests);assert.ok(readHistory(directory,{kind:'task',limit:1}).nextCursor);
const config=parseConfig(JSON.parse(readFileSync(${JSON.stringify(join(installed, "configs/harness.continuous.mock.json"))},'utf8')));assert.equal(config.execution.mode,'continuous');
console.log(JSON.stringify({schemaVersion:2,lifecycle:done.lifecycle,origin:'mock_roles+real_math_worker',liveRequests:0}));`);
const continuousApiOutput = execute(process.execPath, ["continuous-api.mjs"], consumer, env).trim();
writeFileSync(join(consumer, "types.mts"), `import type { RunSnapshot, ResearchOptions, RunEvent, ResearchHistoryQuery, ResourceGrant, PublicResearchNote } from 'math-machine';
declare const state: RunSnapshot;
if(state.schemaVersion===2){const n:number=state.epochNumber; const name:string=state.originalProblem.id;
// @ts-expect-error schema 2 不公开无限 attempts 数组
state.attempts;
}else{state.attempts.length;const version:1=state.schemaVersion;
}
declare const options:ResearchOptions;declare const event:RunEvent;declare const history:ResearchHistoryQuery;declare const grant:ResourceGrant;declare const note:PublicResearchNote;void [options,event,history,grant,note];`);
execute(process.execPath, [join(project, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", "--module", "NodeNext", "--moduleResolution", "NodeNext", "--target", "ES2023", "types.mts"], consumer, env);
assert.equal(sourceVersion().sha256, source.sha256, "包验收期间源码改变，不能宣称同版本通过");
const summary = { root, full, cleanMathEnvironment: full, python, node: process.versions.node, sourceTreeSha256: source.sha256, package: { filename: packed.filename, shasum: packed.shasum, files: packed.files.map(f => f.path), scannedFiles: files.size, credentialAndLocalPathMatches: 0 }, origin: "mock_roles+real_math_worker", liveRequests: 0, continuous: { runId: continuous.runId, schemaVersion: continuous.schemaVersion, grantedRunId: granted.runId, authorizationVersion: granted.authorizationVersion }, commands, apiOutput, continuousApiOutput };
writeFileSync(join(root, "acceptance.json"), JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify({ root, commandCount: commands.length, packageFiles: packed.files.length, apiOutput, continuousApiOutput, origin: summary.origin }, null, 2));
