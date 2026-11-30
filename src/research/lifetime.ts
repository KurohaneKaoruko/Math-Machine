/** 不等待忽略 abort 的第三方 Promise；底层 SDK 仍接收相同 signal。 */
export async function researchAbortable<T>(operation: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return operation;
  let cancel!: () => void;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => { cancel = () => reject(signal.reason); signal.addEventListener("abort", cancel, { once: true }); if (signal.aborted) cancel(); })]);
  } finally { signal.removeEventListener("abort", cancel); }
}
