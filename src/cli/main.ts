#!/usr/bin/env node
import { readFileSync, statSync, existsSync, realpathSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { solve, research, resume, inspect, requestControl, rebuildExports, parseConfig, parseProblemInput, configuredOptions, driverFactoryFor, RunControl, type HarnessConfig } from "../api/index.js";
import { installSigint } from "../runtime/control-channel.js";
import { redactor } from "../storage/redaction.js";
import { evaluate } from "../evaluation/evaluate.js";
const HELP = `math-machine solve|research --problem-file <json> --config <json> [--directory <path>] [--unattended] [--json]
math-machine resume <run-id|directory> [--config <json>] [--answers <json>] [--json]
math-machine inspect <run-id|directory> [--config <json>] [--control pause|cancel] [--json]
math-machine evaluate --suite <suite> --config <json> [--compare-baseline] [--live] [--json]`;
function readJson(path: string, limit = 1048576) {
  if (statSync(path).size > limit) throw new Error("JSON input file exceeds size limit");
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error("Invalid JSON input file"); }
}
function configFile(path: string): HarnessConfig {
  const config = parseConfig(readJson(path, 65536)); config.runRoot = resolve(dirname(path), config.runRoot); return config;
}
export function exitCode(state: any) {
  if (["paused", "awaiting_input", "pausing"].includes(state.lifecycle)) return 3;
  if (state.lifecycle === "cancelled") return 130;
  if (/budget_exhausted/.test(state.terminationReason ?? "")) return 4;
  return state.lifecycle === "failed" ? 5 : 0;
}
export async function main(args = process.argv.slice(2)) {
  if (args.includes("--help") || !args.length) { console.log(HELP); return 0; }
  const command = args[0]!, flags: Record<string, string | boolean> = {}, positional: string[] = [];
  const allowed: Record<string, string[]> = { solve: ["problem-file", "config", "directory", "unattended", "json"], research: ["problem-file", "config", "directory", "unattended", "json"], resume: ["config", "answers", "json"], inspect: ["config", "control", "json", "rebuild-exports"], evaluate: ["suite", "config", "directory", "live", "compare-baseline", "json"] };
  if (!allowed[command]) throw new Error(`Unsupported command; ${HELP}`);
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    const name = arg.slice(2); if (!allowed[command]!.includes(name) || name in flags) throw new Error("Unknown or duplicate CLI option");
    if (["json", "unattended", "rebuild-exports", "live", "compare-baseline"].includes(name)) flags[name] = true;
    else { const value = args[++i]; if (!value || value.startsWith("--")) throw new Error("Missing CLI option value"); flags[name] = value; }
  }
  const config = typeof flags.config === "string" ? configFile(resolve(flags.config)) : undefined;
  const control = new RunControl(), uninstall = installSigint(control); let result: any;
  try {
    if (command === "evaluate") {
      if (positional.length || !config || typeof flags.suite !== "string") throw new Error("evaluate requires --suite core and --config");
      const evaluation = await evaluate({ suite: flags.suite, config, directory: typeof flags.directory === "string" ? flags.directory : undefined, live: flags.live === true, compareBaseline: flags["compare-baseline"] === true, signal: control.signal });
      console.log(flags.json ? JSON.stringify(evaluation) : `评估目录：${evaluation.directory}\n来源：${evaluation.origin}\n正确解决率：${JSON.stringify(evaluation.metrics.correctlyResolvedRate)}\nMock 不能证明真实模型优势。`); return 0;
    } else if (["solve", "research"].includes(command)) {
      if (positional.length || !config || typeof flags["problem-file"] !== "string") throw new Error("solve/research requires --problem-file and --config");
      const problem = parseProblemInput(readJson(resolve(flags["problem-file"]))), runId = `run-${randomUUID()}`;
      const directory = typeof flags.directory === "string" ? resolve(flags.directory) : join(config.runRoot, runId);
      result = await (command === "solve" ? solve : research)({ ...configuredOptions(config, directory, problem), runId, unattended: flags.unattended === true || config.unattended, control });
      result = { ...result, directory };
    } else {
      if (positional.length !== 1) throw new Error("resume/inspect requires one run-id or directory");
      const target = positional[0]!, directory = existsSync(target) ? resolve(target) : join(config?.runRoot ?? resolve("runs/new-harness"), /^run-[A-Za-z0-9-]+$/.test(target) ? target : (() => { throw new Error("Unknown run directory or invalid run-id"); })());
      const snapshot = inspect(directory);
      if (command === "inspect") {
        if (flags.control && flags["rebuild-exports"]) throw new Error("Choose either --control or --rebuild-exports");
        if (flags["rebuild-exports"]) rebuildExports(directory);
        result = flags.control ? { ...snapshot, ...requestControl(directory, flags.control as "pause" | "cancel"), directory } : { ...inspect(directory), directory };
      }
      else {
        const savedConfig = parseConfig(snapshot.config); if (config && JSON.stringify(config) !== JSON.stringify(savedConfig)) throw new Error("resume configuration must match the persisted version; budget reset is not allowed");
        result = { ...await resume({ directory, driverFactory: driverFactoryFor(savedConfig), answers: typeof flags.answers === "string" ? readJson(resolve(flags.answers)) : undefined, control }), directory };
      }
    }
  } finally { uninstall(); }
  console.log(flags.json ? JSON.stringify(result) : `运行：${result.runId}\n目录：${result.directory}\n工程状态：${result.lifecycle}\n数学结果：${result.mathematicalOutcome}\n终止原因：${result.terminationReason ?? "无"}`);
  return command === "inspect" ? 0 : exitCode(result);
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href) main().then(code => { process.exitCode = code; }).catch(error => {
  const value = { schemaVersion: 1, lifecycle: "failed", mathematicalOutcome: "unresolved", terminationReason: "input_or_configuration_error", error: redactor()(String(error)) };
  if (process.argv.includes("--json")) console.log(JSON.stringify(value)); else console.error(value.error);
  process.exitCode = 2;
});
