import type { Model } from "@earendil-works/pi-ai";
/** 由部署者确认的保守费率，不把 SDK 目录占位值视为账单。单位 USD/百万 token。 */
export interface PricingPolicy {
  provider: "openai"; model: string; source: string; checkedAt: string; validUntil: string;
  input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number;
}
export function validatePricing(p: PricingPolicy, model: Pick<Model<any>, "provider" | "id">, now = Date.now()) {
  if (p.provider !== model.provider || p.model !== model.id || !p.source?.trim() || !Number.isFinite(Date.parse(p.checkedAt)) || Date.parse(p.checkedAt) > now || !(Date.parse(p.validUntil) > now)) throw new Error("Cannot guarantee hard cost: missing, expired or mismatched attested pricing");
  for (const k of ["input", "cacheRead", "cacheWrite", "output", "reasoning"] as const) if (!Number.isFinite(p[k]) || p[k] < 0) throw new Error(`Cannot guarantee hard cost: missing rate ${k}`);
}
export function requestBounds(payload: any, model: Model<any>, maximum: number, pricing?: PricingPolicy) {
  if (model.api !== "openai-responses" || !Number.isSafeInteger(model.contextWindow) || model.contextWindow < 1) throw new Error("Cannot guarantee request: unsupported HTTP contract");
  if (!Number.isSafeInteger(payload.max_output_tokens) || payload.max_output_tokens < 16 || payload.max_output_tokens > maximum || payload.model !== model.id) throw new Error("Cannot guarantee output bound");
  if (payload.tools?.some((t: any) => t.type !== "function") || payload.previous_response_id || payload.conversation || payload.service_tier && payload.service_tier !== "default") throw new Error("Cannot bound external tools, hidden context or service-tier pricing");
  const inspect = (v: any) => {
    if (Array.isArray(v)) { v.forEach(inspect); return; }
    if (v && typeof v === "object") { if (["input_image", "input_audio", "input_file"].includes(v.type)) throw new Error("Only text/function HTTP payloads are cost bounded"); Object.values(v).forEach(inspect); }
  }; inspect(payload);
  const payloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
  // 拒绝明显超大的完整载荷（含工具 schema）；实际预留整个模型 contextWindow，
  // 不把字符启发式冒充精确 tokenizer。输出包括推理与可见答案的同一上限。
  if (payloadBytes * 8 + 16384 > model.contextWindow) throw new Error("Cannot guarantee request: complete payload exceeds conservative input envelope");
  if (pricing) validatePricing(pricing, model);
  const inputUpper = model.contextWindow, outputUpper = payload.max_output_tokens;
  const costUpper = pricing ? (inputUpper * Math.max(pricing.input, pricing.cacheRead, pricing.cacheWrite) + outputUpper * Math.max(pricing.output, pricing.reasoning)) / 1e6 : null;
  return { payloadBytes, inputUpper, outputUpper, costUpper };
}
