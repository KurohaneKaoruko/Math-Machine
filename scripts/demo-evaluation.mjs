import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
const root = resolve(process.argv[2] ?? `artifacts/new-harness-demos/evaluation-${Date.now()}`); mkdirSync(root, { recursive: true, mode: 0o700 });
const configPath = join(root, "config.json"), config = JSON.parse(readFileSync("configs/harness.mock.json", "utf8")); config.runRoot = join(root, "runs");
writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
const args = ["dist/src/cli/main.js", "evaluate", "--suite", "core", "--config", configPath, "--compare-baseline", "--directory", join(root, "comparison"), "--json"];
const p = spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
writeFileSync(join(root, "command.json"), JSON.stringify({ executable: process.execPath, args, status: p.status, signal: p.signal, origin: "mock_roles+real_math_worker" }, null, 2) + "\n");
writeFileSync(join(root, "stdout.json"), p.stdout ?? ""); writeFileSync(join(root, "stderr.log"), p.stderr ?? "");
if (p.status !== 0) { console.error(p.stdout, p.stderr); process.exitCode = p.status ?? 1; }
else { const r = JSON.parse(p.stdout); console.log(JSON.stringify({ root, suite: r.suite, origin: r.origin, multi: r.metrics, single: r.comparison.metrics, resourceDeltaMultiMinusSingle: r.comparison.resourceDeltaMultiMinusSingle, perCase: r.rows.map(row => ({ id: row.fixtureId, lifecycle: row.lifecycle, outcome: row.mathematicalOutcome, oracleResolved: row.judgment.correctlyResolved })) }, null, 2)); }
