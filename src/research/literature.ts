import { createHash } from "node:crypto";
import { digest } from "../storage/store.js";
import { WorkbenchStore } from "../storage/workbench-store.js";
import { parseWorkbenchRecord, type ResearchCitation } from "./workbench-schemas.js";
import { redactor } from "../storage/redaction.js";

const sanitize = redactor([], process.env, { truncatePublicText: false });

export interface LiteratureSearchQuery {
  query?: string;
  author?: string;
  title?: string;
  identifier?: string;
  limit?: number;
}

export interface LiteratureRecord {
  stableId: string;
  title: string;
  authors: string[];
  year?: number;
  provider: string;
  url?: string | null;
  abstract: string | null;
}

export type LiteratureProviderRecord = Omit<LiteratureRecord, "provider"> & { provider?: string };

export interface LiteratureFetch {
  stableId: string;
  content: string;
  contentType?: string;
}

export interface LiteratureProvider {
  readonly id: string;
  search(query: LiteratureSearchQuery, signal: AbortSignal): Promise<readonly LiteratureProviderRecord[]>;
  fetch(stableId: string, signal: AbortSignal): Promise<LiteratureFetch>;
}

export interface LiteratureNetworkPolicy {
  allowDomains: string[];
  timeoutMs: number;
  maxResponseBytes: number;
  maxRedirects: number;
}

export const DEFAULT_LITERATURE_NETWORK_POLICY: LiteratureNetworkPolicy = {
  allowDomains: [], timeoutMs: 10_000, maxResponseBytes: 2 * 1024 * 1024, maxRedirects: 3,
};

export type LiteratureUnavailable = { status: "unavailable"; message: string; provider: null };
export type LiteratureSearchResult = { status: "succeeded"; provider: string; results: LiteratureRecord[]; citationIds: string[] } | LiteratureUnavailable;
export type LiteratureFetchResult = { status: "fetched" | "unavailable"; provider: string | null; record?: LiteratureRecord; content?: string; contentDigest?: string; contentPreview?: string; contentUntrusted?: true; instructionLikeText?: boolean; citationId?: string; message?: string };

function text(value: unknown, name: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`文献 ${name} 无效`);
  return value.trim();
}

function optionalText(value: unknown, name: string, max: number) {
  if (value === undefined || value === null || value === "") return undefined;
  return text(value, name, max);
}

function validateQuery(input: LiteratureSearchQuery): LiteratureSearchQuery {
  if (!input || typeof input !== "object") throw new Error("文献搜索条件无效");
  const query = optionalText(input.query, "关键词", 512), author = optionalText(input.author, "作者", 256), title = optionalText(input.title, "标题", 512), identifier = optionalText(input.identifier, "标识符", 256);
  if (!query && !author && !title && !identifier) throw new Error("文献搜索至少需要关键词、作者、标题或标识符");
  const limit = input.limit === undefined ? 10 : Number(input.limit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error("文献结果数量必须在 1 到 50 之间");
  return { ...(query ? { query } : {}), ...(author ? { author } : {}), ...(title ? { title } : {}), ...(identifier ? { identifier } : {}), limit };
}

function validateUrl(value: string | null | undefined, name: string) {
  if (value === null || value === undefined || value === "") return null;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`文献 ${name} URL 无效`); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname))) throw new Error(`文献 ${name} URL 必须使用 HTTPS`);
  if (url.username || url.password || url.search || url.hash) throw new Error(`文献 ${name} URL 包含不允许的凭据或参数`);
  return url.toString();
}

export function normalizeLiteratureRecord(value: unknown, provider: string): LiteratureRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("文献 provider 返回了无效记录");
  const input = value as Record<string, unknown>;
  const stableId = text(input.stableId ?? input.id, "稳定标识符", 512), title = text(input.title, "标题", 4096), authorsValue = input.authors;
  if (!Array.isArray(authorsValue) || authorsValue.length > 128) throw new Error("文献作者字段无效");
  const authors = authorsValue.map(author => text(author, "作者", 512));
  const year = input.year === undefined || input.year === null ? undefined : Number(input.year);
  if (year !== undefined && (!Number.isSafeInteger(year) || year < 0 || year > 9999)) throw new Error("文献年份无效");
  const abstract = input.abstract === undefined || input.abstract === null || input.abstract === "" ? null : text(input.abstract, "摘要", 50_000);
  const url = validateUrl(input.url as string | null | undefined, "来源");
  return sanitize({ stableId, title, authors, ...(year === undefined ? {} : { year }), provider: text(provider, "provider", 256), url, abstract }) as LiteratureRecord;
}

function citationId(workspaceId: string, record: LiteratureRecord) {
  return `citation-${createHash("sha256").update(`${workspaceId}\0${record.provider}\0${record.stableId}`).digest("hex").slice(0, 48)}`;
}

function citationFromRecord(workspaceId: string, record: LiteratureRecord, previous?: ResearchCitation, patch: Partial<ResearchCitation> = {}): ResearchCitation {
  const citation: ResearchCitation = {
    schemaVersion: 1, id: citationId(workspaceId, record), stableId: record.stableId, title: record.title, authors: record.authors,
    ...(record.year === undefined ? {} : { year: record.year }), provider: record.provider, url: record.url, accessedAt: new Date().toISOString(),
    abstract: record.abstract, contentDigest: previous?.contentDigest ?? null, contentPreview: previous?.contentPreview ?? null, contentUntrusted: previous?.contentUntrusted ?? false,
    contentStatus: previous?.contentStatus ?? "metadata", ...patch,
  };
  return parseWorkbenchRecord("ResearchCitation", citation);
}

function sanitizeForStore<T>(store: WorkbenchStore | undefined, value: T): T {
  return (store ? store.sanitize(value) : sanitize(value)) as T;
}

export class LiteratureService {
  constructor(readonly provider: LiteratureProvider | undefined, readonly store?: WorkbenchStore, readonly workspaceId?: string) {}

  async search(input: LiteratureSearchQuery, signal = new AbortController().signal): Promise<LiteratureSearchResult> {
    if (!this.provider) return { status: "unavailable", provider: null, message: "文献服务未配置；不会返回 Mock 文献结果" };
    const query = validateQuery(input); signal.throwIfAborted();
    const raw = await this.provider.search(query, signal); signal.throwIfAborted();
    const records = raw.slice(0, query.limit).map(record => normalizeLiteratureRecord(record, this.provider!.id));
    const citationIds: string[] = [];
    if (this.store && this.workspaceId) for (const record of records) { const saved = this.saveMetadata(record); citationIds.push(saved.id); }
    return sanitizeForStore(this.store, { status: "succeeded", provider: this.provider.id, results: records, citationIds });
  }

  async fetch(stableIdInput: string, signal = new AbortController().signal): Promise<LiteratureFetchResult> {
    if (!this.provider) return { status: "unavailable", provider: null, message: "文献服务未配置；不会获取或伪造来源正文" };
    const stableId = text(stableIdInput, "稳定标识符", 512); signal.throwIfAborted();
    let fetched: LiteratureFetch;
    try {
      fetched = await this.provider.fetch(stableId, signal); signal.throwIfAborted();
    } catch (error) {
      if (signal.aborted) throw error;
      const record = this.findRecord(stableId), previous = record && this.findCitation(record);
      const citation = record && this.store && this.workspaceId
        ? this.store.upsertCitation(this.workspaceId, citationFromRecord(this.workspaceId, record, previous, { contentStatus: "unavailable" }))
       : undefined;
       return sanitizeForStore(this.store, { status: "unavailable", provider: this.provider.id, ...(record ? { record } : {}), message: String(sanitizeForStore(this.store, error instanceof Error ? error.message : String(error))).slice(0, 1024), ...(citation ? { citationId: citation.id } : {}) });
    }
    if (!fetched || typeof fetched.content !== "string") throw new Error("文献 provider 未返回正文");
    const record = this.findRecord(stableId);
    const contentDigest = createHash("sha256").update(fetched.content, "utf8").digest("hex"), content = String(sanitize(fetched.content)), contentPreview = content.slice(0, 16_384), contentUntrusted = true;
    const citation = record && this.store && this.workspaceId ? this.store.upsertCitation(this.workspaceId, citationFromRecord(this.workspaceId, record, this.findCitation(record), { contentDigest, contentPreview, contentUntrusted, contentStatus: "fetched" })) : undefined;
    return sanitizeForStore(this.store, { status: "fetched", provider: this.provider.id, ...(record ? { record } : {}), content, contentDigest, contentPreview, contentUntrusted, instructionLikeText: containsInstructionLikeText(content), ...(citation ? { citationId: citation.id } : {}) }) as LiteratureFetchResult;
  }

  private saveMetadata(record: LiteratureRecord) {
    if (!this.store || !this.workspaceId) throw new Error("保存文献来源需要工作区");
    return this.store.upsertCitation(this.workspaceId, citationFromRecord(this.workspaceId, record, this.findCitation(record)));
  }
  private findCitation(record: LiteratureRecord) { return this.store && this.workspaceId ? this.store.listCitations(this.workspaceId).find(citation => citation.stableId === record.stableId && citation.provider === record.provider) : undefined; }
  private findRecord(stableId: string) { const citation = this.store && this.workspaceId ? this.store.listCitations(this.workspaceId).find(item => item.stableId === stableId && item.provider === this.provider?.id) : undefined; return citation ? normalizeLiteratureRecord(citation, citation.provider) : undefined; }
}

export interface HttpLiteratureProviderConfig {
  id: string;
  searchUrl: string;
  fetchUrlTemplate: string;
  policy: LiteratureNetworkPolicy;
}

function domainAllowed(url: URL, domains: string[]) {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return domains.some(domain => { const normalized = domain.toLowerCase().replace(/^\*\./, "").replace(/\.$/, ""); return host === normalized || host.endsWith(`.${normalized}`); });
}

function validateNetworkPolicy(policy: LiteratureNetworkPolicy) {
  if (!Array.isArray(policy.allowDomains) || policy.allowDomains.length === 0 || policy.allowDomains.length > 32) throw new Error("文献网络策略必须包含 allowlist 域名");
  if (!Number.isSafeInteger(policy.timeoutMs) || policy.timeoutMs < 100 || policy.timeoutMs > 120_000) throw new Error("文献超时时间超出范围");
  if (!Number.isSafeInteger(policy.maxResponseBytes) || policy.maxResponseBytes < 1024 || policy.maxResponseBytes > 16 * 1024 * 1024) throw new Error("文献响应大小超出范围");
  if (!Number.isSafeInteger(policy.maxRedirects) || policy.maxRedirects < 0 || policy.maxRedirects > 5) throw new Error("文献重定向上限超出范围");
}

async function safeFetchText(input: string, policy: LiteratureNetworkPolicy, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  validateNetworkPolicy(policy);
  const controller = new AbortController(), onAbort = () => controller.abort(signal.reason); signal.addEventListener("abort", onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error("literature_timeout")), policy.timeoutMs);
  try {
    let url = new URL(input);
    for (let redirect = 0; ; redirect++) {
      if (!domainAllowed(url, policy.allowDomains)) throw new Error("文献 URL 不在 allowlist 域名内");
      if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname))) throw new Error("文献请求必须使用 HTTPS");
      const response = await fetcher(url, { redirect: "manual", signal: controller.signal });
      if (response.status >= 300 && response.status < 400) {
        if (redirect >= policy.maxRedirects) throw new Error("文献重定向次数超过上限");
        const location = response.headers.get("location"); if (!location) throw new Error("文献重定向缺少目标"); url = new URL(location, url); continue;
      }
      if (!response.ok) throw new Error(`文献 provider HTTP ${response.status}`);
      const declared = Number(response.headers.get("content-length") ?? "0"); if (declared > policy.maxResponseBytes) throw new Error("文献响应超过大小限制");
      if (!response.body) return "";
      const reader = response.body.getReader(), chunks: Uint8Array[] = []; let total = 0;
      while (true) { const part = await reader.read(); if (part.done) break; total += part.value.byteLength; if (total > policy.maxResponseBytes) { await reader.cancel(); throw new Error("文献响应超过大小限制"); } chunks.push(part.value); }
      return new TextDecoder().decode(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))));
    }
  } finally { clearTimeout(timeout); signal.removeEventListener("abort", onAbort); }
}

export function createHttpLiteratureProvider(config: HttpLiteratureProviderConfig, fetcher: typeof fetch = fetch): LiteratureProvider {
  validateNetworkPolicy(config.policy); const id = text(config.id, "provider", 256), searchUrl = validateUrl(config.searchUrl, "搜索")!, template = config.fetchUrlTemplate;
  if (!template || template.length > 4096 || !template.includes("{stableId}")) throw new Error("文献正文 URL 模板必须包含 {stableId}");
  const templateUrl = new URL(template.replace("{stableId}", "placeholder"));
  validateUrl(templateUrl.toString(), "正文");
  if (!domainAllowed(new URL(searchUrl), config.policy.allowDomains) || !domainAllowed(templateUrl, config.policy.allowDomains)) throw new Error("文献 provider URL 不在 allowlist 域名内");
  return {
    id,
    async search(query, signal) {
      const url = new URL(searchUrl); for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
      const body = await safeFetchText(url.toString(), config.policy, signal, fetcher), parsed = JSON.parse(body) as unknown, rows: unknown[] = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray((parsed as any).results) ? (parsed as any).results : [];
      return rows.map((row: unknown) => normalizeLiteratureRecord(row, id));
    },
    async fetch(stableId, signal) {
      const url = template.replace("{stableId}", encodeURIComponent(stableId)), body = await safeFetchText(url, config.policy, signal, fetcher);
      let content = body, contentType: string | undefined;
      try { const parsed = JSON.parse(body) as any; if (parsed && typeof parsed === "object" && typeof parsed.content === "string") { content = parsed.content; contentType = typeof parsed.contentType === "string" ? parsed.contentType : undefined; } } catch { /* provider may return plain text */ }
      return { stableId, content, ...(contentType ? { contentType } : {}) };
    },
  };
}

export function containsInstructionLikeText(value: string) {
  return /ignore\s+(?:all|any|the)\s+previous|system\s+message|developer\s+message|忽略(?:之前|以上).{0,20}(?:指令|要求)/i.test(value);
}

export function literatureContentDigest(value: string) { return digest(value); }
