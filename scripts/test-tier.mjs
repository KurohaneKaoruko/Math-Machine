import { spawnSync } from "node:child_process";
import { readdirSync, mkdtempSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const tier = process.argv[2], directory = tier === "live" ? "dist/tests/live" : tier === "unit" ? "dist/tests/unit" : "dist/tests/integration";
const descriptions = {
  unit: { actual: ["schema/状态/SQLite/预算", "Pi 生命周期契约", "本地锁子进程"], substitutes: ["fauxProvider／模拟 HTTP"], limits: "不验证模型推理质量" },
  mock: { actual: ["真实 Pi Agent", "调度/预算/取消/SQLite", "部分实际 SymPy worker", "SIGKILL 子进程"], substitutes: ["fauxProvider／loopback OpenAI 响应"], limits: "故障回归不等于真实模型验收" },
  integration: { actual: ["Pi Agent", "实际 SymPy worker 和 Linux 资源限制", "CLI/进程锁/恢复/产物"], substitutes: ["脚本化模型响应"], limits: "数学工具集成不是 live 模型测试" },
  live: { actual: ["显式启用时真实 Provider/模型", "Pi Agent", "实际数学 worker 和证据链"], substitutes: [], limits: "缺少 opt-in/配置/凭据/硬预算则 skipped，不算通过" },
};
if (!(tier in descriptions)) throw new Error("Unknown test tier");
const files = readdirSync(directory).filter(f => f.endsWith(".test.js") && (tier !== "mock" || /control|crash|recover|ledger|race|fail|stagnation|parallel|consensus/.test(f))).sort().map(f => join(directory, f));
if (!files.length) throw new Error("No tests in tier");
const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-concurrency=2", ...files], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const root = process.env.MATH_MACHINE_TEST_REPORT_ROOT ?? mkdtempSync(join(existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir(), "mm-tests-")); mkdirSync(root, { recursive: true });
writeFileSync(join(root, `${tier}.tap`), result.stdout ?? ""); writeFileSync(join(root, `${tier}.stderr.log`), result.stderr ?? "");
const count = name => Number((result.stdout ?? "").match(new RegExp(`^# ${name} (\\d+)$`, "m"))?.[1] ?? 0);
const summary = { tier, ...descriptions[tier], files, status: result.status, signal: result.signal, tests: count("tests"), pass: count("pass"), fail: count("fail"), skipped: count("skipped"), reportDirectory: root };
writeFileSync(join(root, `${tier}.json`), JSON.stringify(summary, null, 2) + "\n"); console.log(JSON.stringify(summary, null, 2));
if (result.status !== 0) { console.error((result.stdout ?? "").split("\n").filter((line, i, lines) => line.startsWith("not ok") || /error:|expected:|actual:/.test(line)).join("\n")); console.error(result.stderr); }
process.exitCode = result.status ?? 1;
