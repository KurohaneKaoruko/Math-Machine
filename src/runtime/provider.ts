import { createModels, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { Driver } from "../agents/runner.js";
import { validatePricing, type PricingPolicy } from "./pricing.js";

export interface LiveProviderConfig {
  provider: "openai";
  model: string;
  apiKeyEnv: string;
  maxOutputTokens: number;
  timeoutMs: number;
  pricing?: PricingPolicy;
}

/** 只接通锁定 SDK 已知的 OpenAI HTTP 模型，不静默采用环境中的其他 Provider。 */
export function liveDriver(config: LiveProviderConfig, env = process.env, transport?: Pick<SimpleStreamOptions, "fetch">): Driver {
  if (config.provider !== "openai" || !/^[A-Z][A-Z0-9_]*$/.test(config.apiKeyEnv)) throw new Error("Invalid provider or credential environment name");
  const models = createModels({ identity: { attribution: null } });
  models.setProvider(openaiProvider());
  const model = models.getModel(config.provider, config.model);
  if (!model) throw new Error(`Unknown configured OpenAI model: ${config.model}`);
  const apiKey = env[config.apiKeyEnv];
  if (!apiKey?.trim()) throw new Error(`Missing credential: set ${config.apiKeyEnv}; no offline fallback is enabled`);
  if (model.api !== "openai-responses") throw new Error("Only the tested OpenAI Responses HTTP contract is supported");
  if (!Number.isSafeInteger(config.maxOutputTokens) || config.maxOutputTokens < 16 || config.maxOutputTokens > model.maxTokens) throw new Error("Invalid maxOutputTokens for selected model");
  if (!Number.isSafeInteger(config.timeoutMs) || config.timeoutMs < 1) throw new Error("Invalid timeoutMs");
  if (config.pricing) validatePricing(config.pricing, model);
  return {
    model, origin: "live", requestPolicy: { maxOutputTokens: config.maxOutputTokens, timeoutMs: config.timeoutMs, transport: "openai-http", ...(config.pricing ? { pricing: config.pricing } : {}) },
    streamFn: (selected, context, options) => models.streamSimple(selected, context, {
      ...options, ...transport, apiKey, maxTokens: Math.min(config.maxOutputTokens, options?.maxTokens ?? config.maxOutputTokens),
      timeoutMs: Math.min(config.timeoutMs, options?.timeoutMs ?? config.timeoutMs), maxRetries: 0, identity: { attribution: null },
      onPayload: async (payload, selectedModel) => {
        // 某些目录别名默认省略输出上限；在 SDK 的公开 hook 强制设置，不自行传输。
        const bounded = { ...(payload as object), max_output_tokens: Math.min(config.maxOutputTokens, options?.maxTokens ?? config.maxOutputTokens) };
        const result = await options?.onPayload?.(bounded, selectedModel);
        return result ?? bounded;
      },
    }),
  };
}
