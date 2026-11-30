import { ResearchStore, type ResearchHistoryPage } from "../storage/research-store.js";
import { researchBoundary } from "./boundary.js";

/** 导出只流式读取已提交页；每页前后检查控制，调用方最后发布 manifest。 */
export async function exportResearchHistoryPages(store: ResearchStore, writePage: (page: ResearchHistoryPage, ordinal: number) => void | Promise<void>, options: { signal?: AbortSignal; cursor?: string; limit?: number } = {}) {
  let cursor = options.cursor, pages = 0;
  for (;;) {
    await researchBoundary(options.signal);
    const page = store.history({ ...(cursor ? { cursor } : {}), limit: options.limit ?? 50 });
    if (page.records.length) { options.signal?.throwIfAborted(); await writePage(page, pages++); options.signal?.throwIfAborted(); }
    if (!page.nextCursor) return { pages, stateVersion: page.stateVersion };
    cursor = page.nextCursor;
  }
}
