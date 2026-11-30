import type { PricingPolicy } from "./pricing.js";
export function providerUsage(value: any, rates?: PricingPolicy) {
  const integer = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
  if (!value || !integer(value.input_tokens) || !integer(value.output_tokens) || !integer(value.total_tokens) || value.input_tokens + value.output_tokens !== value.total_tokens) return null;
  const cached = value.input_tokens_details?.cached_tokens, reasoning = value.output_tokens_details?.reasoning_tokens;
  if (!integer(cached) || !integer(reasoning) || cached > value.input_tokens || reasoning > value.output_tokens) return null;
  const costEstimateUsd = rates ? ((value.input_tokens - cached) * rates.input + cached * rates.cacheRead + (value.output_tokens - reasoning) * rates.output + reasoning * rates.reasoning) / 1e6 : null;
  return { tokens: value.total_tokens as number, input: value.input_tokens as number, output: value.output_tokens as number, cacheRead: cached, reasoning, costEstimateUsd, tokenSource: "provider_reported" as const, costSource: rates ? "estimated_from_attested_rates" : "unknown", billedCostUsd: null };
}
