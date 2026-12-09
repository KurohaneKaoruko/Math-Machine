#!/usr/bin/env node
import { readFileSync, statSync, existsSync, realpathSync, openSync, writeSync, closeSync, fsyncSync } from "node:fs";
import { resolve, dirname, join, relative, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { solve, research, resume, inspect, requestControl, rebuildExports, readConfiguration, readHistory, audit, parseConfig, parseProblemInput, configuredOptions, driverFactoryFor, RunControl, type HarnessConfig, type ResearchHistoryQuery } from "../api/index.js";
import { ResearchPersistenceError } from "../storage/research-capacity.js";
import { installSigint } from "../runtime/control-channel.js";
import { redactor } from "../storage/redaction.js";
import { evaluate } from "../evaluation/evaluate.js";
import { startWebServer } from "../web/server.js";
const HELP = `math-machine solve|research --problem-file <json> --config <json> [--directory <path>] [--execution continuous|bounded] [--events-file <new-jsonl>] [--unattended] [--json]
math-machine resume <run-id|directory> [--config <json>] [--answers <json>] [--resource-grant <json>] [--events-file <new-jsonl>] [--json]
math-machine inspect <run-id|directory> [--config <json>] [--control pause|cancel | --rebuild-exports | --audit | --history-kind <kind> --cursor <cursor> --limit <1..128>] [--json]
math-machine evaluate --suite <suite> --config <json> [--compare-baseline] [--live] [--json]
math-machine web [--host <address>] [--port <1..65535>] [--data-root <directory>]`;
function readJson(path: string, limit = 1048576) {
  if (statSync(path).size > limit) throw new Error("JSON input file exceeds size limit");
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error("Invalid JSON input file"); }
}
function configFile(path: string): HarnessConfig {
  const config = parseConfig(readJson(path, 65536)); config.runRoot = resolve(dirname(path), config.runRoot); return config;
}
export function exitCode(state: any) {
  if (["paused", "awaiting_input", "awaiting_capability", "pausing"].includes(state.lifecycle)) return 3;
  if (state.lifecycle === "cancelled") return 130;
  if (state.lifecycle === "awaiting_resource" || /budget_exhausted/.test(state.terminationReason ?? "")) return 4;
  return state.lifecycle === "failed" ? 5 : 0;
}
export async function main(args = process.argv.slice(2)) {
  if (args.includes("--help") || !args.length) { console.log(HELP); return 0; }
  const command = args[0]!, flags: Record<string, string | boolean> = {}, positional: string[] = [];
  const allowed: Record<string, string[]> = { solve: ["problem-file", "config", "directory", "unattended", "execution", "events-file", "json"], research: ["problem-file", "config", "directory", "unattended", "execution", "events-file", "json"], resume: ["config", "answers", "resource-grant", "events-file", "json"], inspect: ["config", "control", "json", "rebuild-exports", "history-kind", "cursor", "limit", "audit"], evaluate: ["suite", "config", "directory", "live", "compare-baseline", "json"], web: ["host", "port", "data-root"] };
  if (!allowed[command]) throw new Error(`Unsupported command; ${HELP}`);
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    const name = arg.slice(2); if (!allowed[command]!.includes(name) || name in flags) throw new Error("Unknown or duplicate CLI option");
    if (["json", "unattended", "rebuild-exports", "live", "compare-baseline", "audit"].includes(name)) flags[name] = true;
    else { const value = args[++i]; if (!value || value.startsWith("--")) throw new Error("Missing CLI option value"); flags[name] = value; }
  }
  if (command === "web") {
    if (positional.length) throw new Error("web does not accept positional arguments");
    const port = flags.port === undefined ? undefined : Number(flags.port);
    if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) throw new Error("--port must be an integer from 0 to 65535");
    const server = await startWebServer({ host: typeof flags.host === "string" ? flags.host : undefined, port, dataRoot: typeof flags["data-root"] === "string" ? resolve(flags["data-root"] as string) : undefined });
    const address = server.address(); console.log(`Math Machine Web listening on http://${address.host}:${address.port}`);
    await new Promise<void>(resolveStop => {
      const stop = () => { void server.close().finally(resolveStop); };
      process.once("SIGINT", stop); process.once("SIGTERM", stop);
    });
    return 0;
  }
  const config = typeof flags.config === "string" ? configFile(resolve(flags.config)) : undefined;
  if (flags.execution && !["continuous", "bounded"].includes(String(flags.execution))) throw new Error("--execution must be continuous or bounded");
  if (command === "solve" && (flags.execution === "continuous" || !flags.execution && config?.execution?.mode === "continuous")) throw new Error("solve is bounded; use research for continuous execution");
  let eventFd: number | undefined, eventFailed = false;
  const checkEventLocation = (directory: string) => { if (typeof flags["events-file"] === "string") { const path = relative(directory, resolve(flags["events-file"])); if (!isAbsolute(path) && path !== ".." && !path.startsWith("../")) throw new Error("--events-file must be outside the authoritative run directory"); } };
  const onEvent = typeof flags["events-file"] === "string" ? (event: unknown) => {
    if (eventFailed) return;
    try { eventFd ??= openSync(resolve(flags["events-file"] as string), "wx", 0o600); writeSync(eventFd, JSON.stringify(redactor()(event)) + "\n"); }
    catch (error) { eventFailed = true; console.error(redactor()(`events-file unavailable; SQLite remains authoritative: ${String(error)}`)); }
  } : undefined;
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
      checkEventLocation(directory);
      const effectiveConfig = flags.execution ? parseConfig({ ...config, execution: { ...config.execution, mode: flags.execution } }) : config;
      const options = { ...configuredOptions(effectiveConfig, directory, problem), runId, unattended: flags.unattended === true || config.unattended, control, onEvent };
      result = command === "solve" ? await solve(options) : await research(options);
      result = { ...result, directory };
    } else {
      if (positional.length !== 1) throw new Error("resume/inspect requires one run-id or directory");
      const target = positional[0]!, directory = existsSync(target) ? resolve(target) : join(config?.runRoot ?? resolve("runs/new-harness"), /^run-[A-Za-z0-9-]+$/.test(target) ? target : (() => { throw new Error("Unknown run directory or invalid run-id"); })());
      checkEventLocation(directory);
      const snapshot = inspect(directory);
      if (command === "inspect") {
        const history = ["history-kind", "cursor", "limit"].some(key => key in flags);
        if ([!!flags.control, !!flags["rebuild-exports"], !!flags.audit, history].filter(Boolean).length > 1) throw new Error("Choose one inspect operation: control, rebuild-exports, audit or history");
        if (flags["rebuild-exports"]) await rebuildExports(directory);
        if (flags.audit) result = { ...await audit(directory, { exports: true, signal: control.signal }), directory };
        else if (history) {
          if (flags.limit && !/^(?:[1-9]|[1-9][0-9]|1[01][0-9]|12[0-8])$/.test(String(flags.limit))) throw new Error("--limit must be an integer from 1 to 128");
          result = { ...readHistory(directory, { ...(flags["history-kind"] ? { kind: flags["history-kind"] as ResearchHistoryQuery["kind"] } : {}), ...(flags.cursor ? { cursor: String(flags.cursor) } : {}), ...(flags.limit ? { limit: Number(flags.limit) } : {}) }), directory };
        } else if (flags.control) { const applied = await requestControl(directory, flags.control as "pause" | "cancel"); result = { ...(applied.queued ? snapshot : inspect(directory)), ...applied, directory }; }
        else result = { ...inspect(directory), directory };
      }
      else {
        const savedConfig = parseConfig(readConfiguration(directory)); if (config && JSON.stringify(config) !== JSON.stringify(savedConfig)) throw new Error("resume configuration must match the persisted version; budget reset is not allowed");
        result = { ...await resume({ directory, driverFactory: driverFactoryFor(savedConfig), answers: typeof flags.answers === "string" ? readJson(resolve(flags.answers)) : undefined, resourceGrant: typeof flags["resource-grant"] === "string" ? readJson(resolve(flags["resource-grant"])) : undefined, control, onEvent }), directory };
      }
    }
  } finally { uninstall(); if (eventFd !== undefined) { try { fsyncSync(eventFd); } catch (error) { console.error(redactor()(`events-file flush failed; SQLite remains authoritative: ${String(error)}`)); } finally { closeSync(eventFd); } } }
  console.log(flags.json ? JSON.stringify(result) : result.lifecycle ? `运行：${result.runId}\n目录：${result.directory}\n工程状态：${result.lifecycle}\n数学结果：${result.mathematicalOutcome}\n等待原因：${result.suspensionReason ?? "无"}\n终止原因：${result.terminationReason ?? "无"}` : JSON.stringify(result, null, 2));
  return command === "inspect" ? 0 : exitCode(result);
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href) main().then(code => { process.exitCode = code; }).catch(error => {
  const persistence = error instanceof ResearchPersistenceError;
  const value = { schemaVersion: persistence ? 2 : 1, lifecycle: "failed", mathematicalOutcome: "unresolved", terminationReason: persistence ? "persistence_failure" : "input_or_configuration_error", error: redactor()(String(error)) };
  if (process.argv.includes("--json")) console.log(JSON.stringify(value)); else console.error(value.error);
  process.exitCode = persistence ? 5 : 2;
});
