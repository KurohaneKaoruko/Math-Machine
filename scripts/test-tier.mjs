import { spawnSync } from "node:child_process";
import { readdirSync, mkdtempSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { sourceVersion } from "./source-version.mjs";
const tier = process.argv[2], directory = ["live", "live-research"].includes(tier) ? "dist/tests/live" : tier === "endurance" ? "dist/tests/endurance" : tier === "unit" ? "dist/tests/unit" : "dist/tests/integration";
const descriptions = {
  unit: { actual: ["schema/状态/SQLite/预算", "Pi 生命周期契约", "本地锁子进程"], substitutes: ["fauxProvider／模拟 HTTP"], limits: "不验证模型推理质量" },
  mock: { actual: ["真实 Pi Agent", "调度/预算/取消/SQLite", "部分实际 SymPy worker", "SIGKILL 子进程"], substitutes: ["fauxProvider／loopback OpenAI 响应"], limits: "故障回归不等于真实模型验收" },
  integration: { actual: ["Pi Agent", "实际 SymPy worker 和 Linux 资源限制", "CLI/进程锁/恢复/产物"], substitutes: ["脚本化模型响应"], limits: "数学工具集成不是 live 模型测试" },
  live: { actual: ["显式启用时真实 Provider/模型", "Pi Agent", "实际数学 worker 和证据链"], substitutes: [], limits: "缺少 opt-in/配置/凭据/硬预算则 skipped，不算通过" },
  "live-research": { actual: ["独立显式授权后的真实持续模型", "Pi Agent", "实际数学 worker 和累计账本"], substitutes: [], limits: "缺少双 opt-in／有限费用／调用／活动时间授权时零请求并 skipped" },
  endurance: { actual: ["至少100个真实Pi周期", "实际SymPy和独立数学门禁", "10000条合成历史和1000次后续账本变更"], substitutes: ["fauxProvider及脚本指定晚期答案", "明确标记的合成历史／账本负载"], limits: "确定性短时耐久；不是30分钟墙钟或真实模型质量" },
};
if (!(tier in descriptions)) throw new Error("Unknown test tier");
const files = readdirSync(directory).filter(f => f.endsWith(".test.js") && (tier !== "mock" || /control|crash|recover|ledger|race|fail|stagnation|parallel|consensus/.test(f)) && (tier !== "live" || f !== "research-provider.test.js") && (tier !== "live-research" || f === "research-provider.test.js")).sort().map(f => join(directory, f));
if (!files.length) throw new Error("No tests in tier");
if (process.argv.includes("--list")) { console.log(JSON.stringify({ tier, files, executed: false })); process.exit(0); }
const started = performance.now(), source = sourceVersion();
const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-concurrency=2", ...files], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const root = process.env.MATH_MACHINE_TEST_REPORT_ROOT ?? mkdtempSync(join(existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir(), "mm-tests-")); mkdirSync(root, { recursive: true });
writeFileSync(join(root, `${tier}.tap`), result.stdout ?? ""); writeFileSync(join(root, `${tier}.stderr.log`), result.stderr ?? "");
const count = name => Number((result.stdout ?? "").match(new RegExp(`^# ${name} (\\d+)$`, "m"))?.[1] ?? 0);
const summary = { tier, ...descriptions[tier], node: process.version, sourceTreeSha256: source.sha256, actualDurationMs: performance.now() - started, virtualTime: false, overlaps: tier === "mock" ? ["integration"] : [], files, status: result.status, signal: result.signal, tests: count("tests"), pass: count("pass"), fail: count("fail"), skipped: count("skipped"), reportDirectory: root };
writeFileSync(join(root, "source-sha256.json"), JSON.stringify(source, null, 2) + "\n");
writeFileSync(join(root, `${tier}.json`), JSON.stringify(summary, null, 2) + "\n"); console.log(JSON.stringify(summary, null, 2));
if (result.status !== 0) { console.error((result.stdout ?? "").split("\n").filter((line, i, lines) => line.startsWith("not ok") || /error:|expected:|actual:/.test(line)).join("\n")); console.error(result.stderr); }
process.exitCode = result.status ?? 1;
