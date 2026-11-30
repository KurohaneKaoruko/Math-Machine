import type { Driver } from "../agents/runner.js";
import { requestBounds, validatePricing } from "../runtime/pricing.js";
import type { ExecutionPolicy } from "./policy.js";

export class ResearchSpendAuthorizationError extends Error { readonly reason = "spend_authorization"; }
/** 配置授权检查与实际 SDK payload 上限检查都必须在首个 HTTP 派发前完成。 */
export function validateResearchSpend(policy: ExecutionPolicy, driver: Driver) {
  if (policy.provider.mode !== driver.origin) throw new ResearchSpendAuthorizationError("Research origin mismatch; no Mock fallback or provider switch is allowed");
  if (driver.origin === "mock") return;
  if (policy.provider.mode !== "live" || policy.provider.provider !== driver.model.provider || policy.provider.model !== driver.model.id || driver.requestPolicy?.transport !== "openai-http") throw new ResearchSpendAuthorizationError("Research provider/model identity mismatch");
  if (policy.budget.global.costUsd === null && !policy.allowUnboundedSpend) throw new ResearchSpendAuthorizationError("Continuous live research requires a finite cumulative hard cost or execution.allowUnboundedSpend=true");
  const hardCost = policy.budget.global.costUsd !== null || policy.budget.branch.costUsd !== null;
  if (hardCost && !policy.pricing) throw new ResearchSpendAuthorizationError("Cannot guarantee hard cost without complete attested pricing");
  if (policy.pricing) validatePricing(policy.pricing, driver.model);
  if (!driver.requestPolicy || !Number.isSafeInteger(driver.requestPolicy.maxOutputTokens) || driver.requestPolicy.maxOutputTokens < 16 || driver.requestPolicy.maxOutputTokens > driver.model.maxTokens || !Number.isSafeInteger(driver.requestPolicy.timeoutMs) || driver.requestPolicy.timeoutMs < 1) throw new ResearchSpendAuthorizationError("Cannot guarantee finite research request bounds");
}
export function researchRequestBounds(policy: ExecutionPolicy, driver: Driver, payload: unknown) {
  validateResearchSpend(policy, driver);
  if (driver.origin === "mock") return { payloadBytes: Buffer.byteLength(JSON.stringify(payload)), inputUpper: 0, outputUpper: driver.requestPolicy?.maxOutputTokens ?? 2048, costUpper: 0 };
  const bounds = requestBounds(payload, driver.model, driver.requestPolicy!.maxOutputTokens, policy.pricing ?? undefined);
  if ((policy.budget.global.costUsd !== null || policy.budget.branch.costUsd !== null) && (bounds.costUpper === null || !Number.isFinite(bounds.costUpper))) throw new ResearchSpendAuthorizationError("Cannot guarantee finite hard-cost request upper bound");
  return bounds;
}
