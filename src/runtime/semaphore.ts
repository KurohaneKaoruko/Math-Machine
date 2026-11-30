export class Semaphore {
  private active = 0;
  private readonly queue: { resolve: () => void; reject: (error: unknown) => void; signal?: AbortSignal; abort: () => void }[] = [];
  constructor(readonly limit: number) { if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid concurrency limit"); }
  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.active < this.limit) this.active++;
    else await new Promise<void>((resolve, reject) => {
      const entry = { resolve, reject, signal, abort: () => { const i = this.queue.indexOf(entry); if (i >= 0) this.queue.splice(i, 1); reject(signal!.reason); } };
      this.queue.push(entry); signal?.addEventListener("abort", entry.abort, { once: true });
    });
    let released = false;
    return () => {
      if (released) return; released = true;
      const next = this.queue.shift();
      if (next) { next.signal?.removeEventListener("abort", next.abort); next.resolve(); } else this.active--;
    };
  }
  async use<T>(fn: () => Promise<T>, signal?: AbortSignal) { const release = await this.acquire(signal); try { signal?.throwIfAborted(); return await fn(); } finally { release(); } }
}
