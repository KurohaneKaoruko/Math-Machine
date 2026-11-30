import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { parseConfig } from "../dist/src/api/index.js";
const directory = resolve(process.argv[2] ?? `artifacts/new-harness-demos/live-check-${Date.now()}`);
if (existsSync(directory)) throw new Error("Choose a new live acceptance directory");
mkdirSync(directory, { recursive: true, mode: 0o700 });
const configPath = process.env.MATH_MACHINE_LIVE_CONFIG;
const checks = { explicitOptIn: process.env.MATH_MACHINE_LIVE === "1", configProvided: Boolean(configPath), commonCredentialAvailable: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"].some(name => Boolean(process.env[name]?.trim())) };
let config, reason;
if (!checks.explicitOptIn) reason = "MATH_MACHINE_LIVE=1 was not explicitly provided";
else if (!configPath) reason = "MATH_MACHINE_LIVE_CONFIG must point to a schemaVersion=1 JSON config with actual account model, valid attested pricing, hard USD and active-time limits";
else {
  config = parseConfig(JSON.parse(readFileSync(configPath, "utf8")));
  if (config.provider.mode !== "live") reason = "Mock configuration cannot validate a live model";
  else if (!process.env[config.provider.apiKeyEnv]?.trim()) reason = `Missing credential environment ${config.provider.apiKeyEnv}`;
  else if (config.budget?.global.costUsd == null || !config.activeTimeLimitMs) reason = "Explicit hard USD and active-time budgets are required";
}
if (reason) {
  const result = { schemaVersion: 1, status: "blocked", liveValidated: false, actualProviderRequests: 0, checks, reason, nextCommand: "MATH_MACHINE_LIVE=1 MATH_MACHINE_LIVE_CONFIG=/absolute/path/live.json node scripts/live-acceptance.mjs", prerequisite: "Set only environment credentials; select an actually available model and deployment-attested pricing; do not put credentials into command arguments or JSON. See docs/budgets.md.", directory };
  writeFileSync(join(directory, "live-acceptance.json"), JSON.stringify(result, null, 2) + "\n"); console.log(JSON.stringify(result, null, 2));
} else {
  const p = spawnSync(process.execPath, ["scripts/test-tier.mjs", "live"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, MATH_MACHINE_LIVE_RUN_ROOT: directory, MATH_MACHINE_TEST_REPORT_ROOT: directory } });
  writeFileSync(join(directory, "execution.stdout.log"), p.stdout ?? ""); writeFileSync(join(directory, "execution.stderr.log"), p.stderr ?? "");
  const report = JSON.parse(readFileSync(join(directory, "live.json"), "utf8"));
  const validated = p.status === 0 && report.pass > 0 && report.skipped === 0;
  const result = { schemaVersion: 1, status: validated ? "validated" : "failed_or_skipped", liveValidated: validated, checks, directory, testReport: "live.json" };
  writeFileSync(join(directory, "live-acceptance.json"), JSON.stringify(result, null, 2) + "\n"); console.log(JSON.stringify(result, null, 2)); process.exitCode = validated ? 0 : 1;
}
