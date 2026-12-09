import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parseWorkbenchRecord, type LeanDiagnostic, type LeanEnvironmentConfig, type LeanVerification } from "./workbench-schemas.js";
import { WorkbenchStore } from "../storage/workbench-store.js";
import { redactor } from "../storage/redaction.js";

export type LeanEnvironmentStatus =
  | { status: "available"; config: LeanEnvironmentConfig; resolvedExecutable: string; detectedVersion: string }
  | { status: "unavailable"; reason: string }
  | { status: "rejected"; reason: string };

export interface LeanCheckOptions {
  signal?: AbortSignal;
  input?: string;
  store?: WorkbenchStore;
  workspaceId?: string;
}

export interface LeanCheckResult extends Omit<LeanVerification, "id" | "workspaceId"> {
  id: string;
  workspaceId?: string;
  status: LeanVerification["status"];
  reason?: string;
}

interface ProcessResult { stdout: string; stderr: string; exitCode: number | null; signal: string | null; reason?: "timed_out" | "cancelled" | "output_limit" | "spawn_failed" }

const MAX_PATH = 4096;
const SAFE_TARGET = /^[A-Za-z0-9_.:/-]{1,256}$/;

function digestText(value: string | Buffer) { return createHash("sha256").update(value).digest("hex"); }
const sanitize = redactor([], process.env, { truncatePublicText: false });
function cleanOutput(value: string, limit: number) { const clean = String(sanitize(value)); return clean.length > limit ? `${clean.slice(0, limit)}…[TRUNCATED]` : clean; }
function errorText(error: unknown) { return cleanOutput(String(error instanceof Error ? error.message : error), 1024); }

function rejectSymlink(path: string, label: string) {
  if (lstatSync(path).isSymbolicLink()) throw new Error(`${label} 不能是符号链接`);
}

function validateProjectRoot(input: unknown) {
  if (typeof input !== "string" || !input || input.length > MAX_PATH || !isAbsolute(input)) throw new Error("Lean projectRoot 必须是绝对路径");
  if (!existsSync(input) || !statSync(input).isDirectory()) throw new Error("Lean 项目根不存在或不是目录");
  rejectSymlink(input, "Lean 项目根");
  return realpathSync(input);
}

function validateExecutable(input: unknown) {
  if (typeof input !== "string" || !input || input.length > MAX_PATH) throw new Error("Lean executable 无效");
  if (input.includes("\0") || input.includes("\n") || input.includes("\r")) throw new Error("Lean executable 包含非法字符");
  const resolved = isAbsolute(input) ? input : input;
  if (isAbsolute(resolved)) {
    if (!existsSync(resolved) || !statSync(resolved).isFile()) throw new Error("Lean executable 不存在");
    rejectSymlink(resolved, "Lean executable");
    accessSync(resolved, constants.X_OK);
    if (!/^lean(?:\.exe)?$|^lake(?:\.exe)?$/.test(basename(resolved))) throw new Error("Lean executable 必须是 lean 或 lake");
  } else if (!/^lean(?:\.exe)?$|^lake(?:\.exe)?$/.test(resolved)) throw new Error("Lean executable 必须是 lean 或 lake");
  return resolved;
}

function validateRelativeFile(root: string, value: unknown, required: boolean) {
  if (value === undefined || value === null || value === "") { if (required) throw new Error("Lean entryFile 未配置"); return undefined; }
  if (typeof value !== "string" || value.length > MAX_PATH || isAbsolute(value) || value.includes("\0")) throw new Error("Lean entryFile 必须是项目根内的相对路径");
  const candidate = resolve(root, value), rel = relative(root, candidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("Lean entryFile 越出项目根");
  if (!existsSync(candidate) || !statSync(candidate).isFile()) throw new Error("Lean entryFile 不存在");
  rejectSymlink(candidate, "Lean entryFile");
  const real = realpathSync(candidate), realRel = relative(root, real);
  if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) throw new Error("Lean entryFile 解析后越出项目根");
  return rel;
}

function validateConfig(config: LeanEnvironmentConfig) {
  parseWorkbenchRecord("LeanEnvironmentConfig", config);
  const projectRoot = validateProjectRoot(config.projectRoot), executable = validateExecutable(config.executable);
  const entryFile = validateRelativeFile(projectRoot, config.entryFile, config.command === "lean-file");
  if (config.target !== undefined && config.target !== null && !SAFE_TARGET.test(config.target)) throw new Error("Lean target 包含非法字符");
  return { ...config, projectRoot, executable, ...(entryFile ? { entryFile } : {}) };
}

function processGroupKill(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return;
  try { process.kill(-pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
}

async function runProcess(executable: string, args: string[], cwd: string, timeoutMs: number, maxOutputBytes: number, signal?: AbortSignal): Promise<ProcessResult> {
  signal?.throwIfAborted();
  return await new Promise<ProcessResult>((resolveResult, rejectResult) => {
    const child = spawn(executable, args, { cwd, detached: true, shell: false, stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" } });
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), reason: ProcessResult["reason"], killTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = (why: NonNullable<ProcessResult["reason"]>) => { if (reason) return; reason = why; try { processGroupKill(child.pid, "SIGTERM"); } catch (error) { rejectResult(error); return; } killTimer = setTimeout(() => { try { processGroupKill(child.pid, "SIGKILL"); } catch {} }, 150); };
    const onAbort = () => stop("cancelled");
    const timer = setTimeout(() => stop("timed_out"), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    const append = (target: "stdout" | "stderr", chunk: Buffer) => {
      const next = target === "stdout" ? Buffer.concat([stdout, chunk]) : Buffer.concat([stderr, chunk]);
      if (next.length > maxOutputBytes) stop("output_limit");
      if (target === "stdout") stdout = next.subarray(0, maxOutputBytes); else stderr = next.subarray(0, maxOutputBytes);
    };
    child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk)); child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
    child.on("error", error => { reason ||= "spawn_failed"; stderr = Buffer.from(errorText(error)); });
    child.on("close", (exitCode, closeSignal) => {
      clearTimeout(timer); if (killTimer) clearTimeout(killTimer); signal?.removeEventListener("abort", onAbort);
      resolveResult({ stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"), exitCode, signal: closeSignal, ...(reason ? { reason } : {}) });
    });
  });
}

function parseDiagnostics(output: string, max = 2048): LeanDiagnostic[] {
  const result: LeanDiagnostic[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim() || result.length >= max) continue;
    const match = line.match(/^(?:(.*?):(\d+):(\d+):\s*)?(error|warning|info|warning|[A-Za-z]+)?\s*:??\s*(.*)$/i);
    const severity = /error/i.test(line) ? "error" : /warning/i.test(line) ? "warning" : /info/i.test(line) ? "info" : "unknown";
    const parsed = match && match[2] && match[3] ? { file: match[1] ?? null, line: Number(match[2]), column: Number(match[3]) } : { file: null, line: null, column: null };
    result.push({ severity, message: cleanOutput((match?.[5] || line).trim(), 4096) || "Lean 输出", raw: cleanOutput(line, 4096), ...parsed });
  }
  return result;
}

export async function discoverLeanEnvironment(input: LeanEnvironmentConfig): Promise<LeanEnvironmentStatus> {
  let config: ReturnType<typeof validateConfig>;
  try { config = validateConfig(input); } catch (error) { return { status: "rejected", reason: errorText(error) }; }
  try {
    const result = await runProcess(config.executable, ["--version"], config.projectRoot, Math.min(config.timeoutMs, 30_000), config.maxOutputBytes);
    if (result.reason === "timed_out") return { status: "unavailable", reason: "Lean 版本探测超时" };
    if (result.reason || result.exitCode !== 0) return { status: "unavailable", reason: `Lean 环境不可用: ${cleanOutput(result.stderr || result.stdout, 1024)}` };
    const detectedVersion = cleanOutput(result.stdout.trim(), 1024);
    if (!detectedVersion) return { status: "unavailable", reason: "Lean 未返回版本信息" };
    return { status: "available", config: config as LeanEnvironmentConfig, resolvedExecutable: config.executable, detectedVersion };
  } catch (error) { return { status: "unavailable", reason: `Lean 环境不可用: ${errorText(error)}` }; }
}

export async function checkLean(configInput: LeanEnvironmentConfig, options: LeanCheckOptions = {}): Promise<LeanCheckResult> {
  let config: ReturnType<typeof validateConfig>;
  try { config = validateConfig(configInput); } catch (error) {
    return { schemaVersion: 1, id: `lean-check-${randomUUID()}`, projectVersion: configInput.projectVersion ?? "unknown", inputDigest: digestText(String(options.input ?? configInput.entryFile ?? "")), command: configInput.command, entryFile: configInput.entryFile ?? null, target: configInput.target ?? null, toolVersion: configInput.toolVersion ?? "unknown", status: "rejected", validity: "stale", diagnostics: [{ severity: "error", message: errorText(error), raw: errorText(error), file: null, line: null, column: null }], outputDigest: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}), reason: errorText(error) };
  }
  const inputPath = config.entryFile ? join(config.projectRoot, config.entryFile) : config.projectRoot, inputBytes = config.entryFile ? readFileSync(inputPath) : Buffer.from(`${config.command}\0${config.target ?? ""}`), inputDigest = createHash("sha256").update(inputBytes).digest("hex"), startedAt = new Date().toISOString();
  const args = config.command === "lean-file" ? [config.entryFile!] : ["build", ...(config.target ? [config.target] : [])];
  let execution: ProcessResult;
  try { execution = await runProcess(config.executable, args, config.projectRoot, config.timeoutMs, config.maxOutputBytes, options.signal); }
  catch (error) { execution = { stdout: "", stderr: errorText(error), exitCode: null, signal: null, reason: options.signal?.aborted ? "cancelled" : "spawn_failed" }; }
  const combined = cleanOutput(`${execution.stdout}\n${execution.stderr}`.trim(), config.maxOutputBytes), outputDigest = digestText(combined), diagnostics = parseDiagnostics(combined);
  const status: LeanVerification["status"] = execution.reason === "timed_out" ? "timed_out" : execution.reason === "cancelled" ? "cancelled" : execution.reason === "spawn_failed" ? "unavailable" : execution.reason === "output_limit" ? "failed" : execution.exitCode === 0 ? "passed" : "failed";
  const result: LeanCheckResult = { schemaVersion: 1, id: `lean-check-${randomUUID()}`, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}), projectVersion: config.projectVersion, inputDigest, command: config.command, entryFile: config.entryFile ?? null, target: config.target ?? null, toolVersion: config.toolVersion, status, validity: status === "passed" ? "current" : "stale", diagnostics, outputDigest, createdAt: startedAt, updatedAt: new Date().toISOString(), ...(execution.reason ? { reason: execution.reason } : {}) };
  if (options.store && options.workspaceId) options.store.saveLeanVerification(result as LeanVerification, "lean_check_completed");
  return result;
}

export function leanInputDigest(projectRoot: string, entryFile?: string) {
  const root = validateProjectRoot(projectRoot), file = validateRelativeFile(root, entryFile, false);
  return digestText(file ? readFileSync(join(root, file)) : root);
}
