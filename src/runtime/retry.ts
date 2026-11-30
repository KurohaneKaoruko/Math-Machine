import { setTimeout as delay } from "node:timers/promises";
export function retryable(status: number | null, message: string) {
  if (status !== null) return [408, 409, 429].includes(status) || status >= 500 && status < 600;
  if (/permission|configuration|credential|guarantee|budget|invalid|aborted|cancel/i.test(message)) return false;
  return /ECONN|ETIMEDOUT|fetch failed|socket|stream ended|stream.*disconnect|network/i.test(message);
}
export const backoff = (attempt: number, baseMs: number, signal?: AbortSignal) => delay(Math.min(10000, baseMs * 2 ** (attempt - 1)), undefined, { signal });
