import { parseConfig, type HarnessConfig } from "../runtime/config.js";
import { liveDriver } from "../runtime/provider.js";
import { resolveExecutionPolicy } from "../research/policy.js";
import { researchRequestBounds } from "../research/spend.js";

/** 纯本地前置检查：即使环境存在 Key，也必须有独立长程 opt-in 和有限收费授权。 */
export function preflightLiveResearch(value: unknown, environment: NodeJS.ProcessEnv = process.env): { status: "blocked"; reason: string; actualProviderRequests: 0 } | { status: "ready"; config: HarnessConfig } {
  const blocked = (reason: string) => ({ status: "blocked" as const, reason, actualProviderRequests: 0 as const });
  if (environment.MATH_MACHINE_LIVE !== "1" || environment.MATH_MACHINE_LIVE_RESEARCH !== "1") return blocked("真实长程研究需同时显式设置 MATH_MACHINE_LIVE=1 和 MATH_MACHINE_LIVE_RESEARCH=1");
  if (value === undefined) return blocked("缺少 MATH_MACHINE_LIVE_CONFIG 版本化配置；不会选择 Mock 替代");
  const config = parseConfig(value);
  if (config.provider.mode !== "live") return blocked("真实模型验收拒绝 Mock 配置");
  if (config.execution?.mode !== "continuous") return blocked("长程在线验收要求显式 execution.mode=continuous");
  if (!Number.isFinite(config.budget?.global.costUsd) || !(config.budget!.global.costUsd! > 0) || !Number.isSafeInteger(config.budget?.global.modelRequests) || !(config.budget!.global.modelRequests! > 0) || !config.activeTimeLimitMs) return blocked("在线验收必须提供正的有限累计 USD、modelRequests 和 activeTimeLimitMs；不使用无限费用确认替代测试授权");
  if (!environment[config.provider.apiKeyEnv]?.trim()) return blocked(`缺少凭据环境变量 ${config.provider.apiKeyEnv}；不读取或打印凭据`);
  const driver = liveDriver(config.provider, environment), policy = resolveExecutionPolicy(config, "research");
  // 完整真实 payload 仍由同一 runtime 在每次派发前独立检查；此处不发 HTTP。
  researchRequestBounds(policy, driver, { input: "本地费用和模型配置预检，不发出请求" });
  return { status: "ready", config };
}
