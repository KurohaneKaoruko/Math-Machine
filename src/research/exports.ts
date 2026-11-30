import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { ResearchStore, type RecordKind } from "../storage/research-store.js";
import { safePath, type ArtifactRef } from "../storage/artifacts.js";
import { canonical, digest } from "../storage/store.js";
import { researchSnapshot } from "./snapshot.js";
import type { ResearchSnapshot } from "../domain/research.js";
import { researchBoundary } from "./boundary.js";
import { readAuthorization } from "./authorization.js";
import { fault } from "../runtime/fault.js";

export interface ResearchShardIndex { tip: ArtifactRef | null; pages: number; records: number; throughVersion: number }
export interface ResearchManifest { schemaVersion: 2; runId: string; stateVersion: number; lastCommitHash: string; exports: ArtifactRef[]; history: ResearchShardIndex; events: ResearchShardIndex }
export interface ResearchIndexPage { schemaVersion: 2; runId: string; kind: "history" | "events"; ordinal: number; records: number; page: ArtifactRef; previous: ArtifactRef | null }
const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
export function readResearchExport(directory: string, ref: ArtifactRef) {
  if (!/^(?:result\.json|checkpoint\.json|report\.md|(?:history|events)\/(?:page|index)-[a-f0-9]{64}\.json)$/.test(ref.path)) throw new Error("Invalid research export path");
  const bytes = readFileSync(safePath(directory, ref.path));
  if (bytes.length !== ref.bytes || sha(bytes) !== ref.sha256) throw new Error(`Research export digest mismatch: ${ref.path}`);
  return bytes;
}
export function readResearchManifest(store: ResearchStore): ResearchManifest | null {
  if (!existsSync(safePath(store.directory, "manifest.json"))) return null;
  const manifest = JSON.parse(readFileSync(safePath(store.directory, "manifest.json"), "utf8")), head = store.head();
  if (manifest.schemaVersion !== 2 || manifest.runId !== head.runId || !Number.isSafeInteger(manifest.stateVersion) || manifest.stateVersion < 1 || manifest.stateVersion > head.stateVersion || store.commits(manifest.stateVersion - 1, 1)[0]?.hash !== manifest.lastCommitHash || !Array.isArray(manifest.exports) || digest(manifest.exports.map((ref: ArtifactRef) => ref.path).sort()) !== digest(["result.json", "checkpoint.json", "report.md"].sort())) throw new Error("Invalid research export manifest identity/version");
  for (const kind of ["history", "events"] as const) {
    const index = manifest[kind];
    if (!index || index.throughVersion !== manifest.stateVersion || !Number.isSafeInteger(index.pages) || index.pages < 0 || !Number.isSafeInteger(index.records) || index.records < 0 || (index.pages === 0) !== (index.tip === null)) throw new Error("Invalid research export shard index");
    if (index.tip) { const tip = JSON.parse(readResearchExport(store.directory, index.tip).toString("utf8")); if (tip.runId !== head.runId || tip.ordinal !== index.pages || tip.kind !== kind) throw new Error("Invalid research export index tip"); }
  }
  return manifest as ResearchManifest;
}
export function researchReport(snapshot: ResearchSnapshot) {
  return `# 持续数学研究报告\n\n运行 ${snapshot.runId}；schema 2；提交版本 ${snapshot.stateVersion}；策略 continuous。\n\n生命周期 ${snapshot.lifecycle}；数学结果 ${snapshot.mathematicalOutcome}；周期 ${snapshot.epochNumber}。\n最后实质进展 ${snapshot.lastProgressAt ?? "尚无"}；等待原因 ${snapshot.suspensionReason ?? "无"}；下一唤醒 ${snapshot.nextWakeAt ?? "无"}。\n\n以下为有界工作摘要，不是完整历史或证明；缺口列表可能分页／截断（${snapshot.coverageTruncated}）。笔记仅为来源索引，不提升结论等级。\n\n\`\`\`json\n${JSON.stringify(snapshot, null, 2)}\n\`\`\`\n\n历史与事件按 manifest 的链式页索引读取；导出版本必须与 SQLite 当前提交比较。Mock 只验证工程流程，独立意见不是数学证明；真实模型研究质量须另行授权验收。\n`;
}
/** 摘要固定大小，历史／事件只追加新页；manifest 最后发布，一个版本绑定全部产物。 */
export async function exportResearch(store: ResearchStore, options: { signal?: AbortSignal; rebuild?: boolean; onPage?: (ref: ArtifactRef) => void } = {}): Promise<ResearchManifest> {
  options.signal?.throwIfAborted(); const snapshot = researchSnapshot(store), version = snapshot.stateVersion;
  const previous = options.rebuild ? null : readResearchManifest(store);
  const write = (path: string, bytes: string): ArtifactRef => { options.signal?.throwIfAborted(); store.writeFile(path, bytes); const ref = { path, bytes: Buffer.byteLength(bytes), sha256: sha(bytes) }; options.onPage?.(ref); return ref; };
  const append = (kind: "history" | "events", data: unknown[], index: ResearchShardIndex) => {
    const body = canonical({ schemaVersion: 2, runId: snapshot.runId, stateVersion: version, records: data }) + "\n";
    const page = write(`${kind}/page-${sha(body)}.json`, body);
    const entry: ResearchIndexPage = { schemaVersion: 2, runId: snapshot.runId, kind, ordinal: index.pages + 1, records: data.length, page, previous: index.tip };
    const bytes = canonical(entry) + "\n", tip = write(`${kind}/index-${sha(bytes)}.json`, bytes);
    fault("research_export_page"); return { tip, pages: index.pages + 1, records: index.records + data.length, throughVersion: version };
  };
  let history: ResearchShardIndex = previous?.history ?? { tip: null, pages: 0, records: 0, throughVersion: 0 }, events: ResearchShardIndex = previous?.events ?? { tip: null, pages: 0, records: 0, throughVersion: 0 };
  let after: [number, string, string, number] = [history.throughVersion, "\uffff", "\uffff", Number.MAX_SAFE_INTEGER];
  for (;;) {
    await researchBoundary(options.signal);
    const rows = store.db.prepare("SELECT sequence,kind,id,revision FROM record_versions WHERE (sequence,kind,id,revision)>(?,?,?,?) AND sequence<=? ORDER BY sequence,kind,id,revision LIMIT 128").all(...after, version) as unknown as { sequence: number; kind: RecordKind; id: string; revision: number }[];
    if (!rows.length) break;
    history = append("history", rows.map(row => store.version(row.kind, row.id, row.revision)!), history);
    const last = rows.at(-1)!; after = [last.sequence, last.kind, last.id, last.revision];
  }
  for (let afterSequence = events.throughVersion; afterSequence < version;) {
    await researchBoundary(options.signal);
    const page = store.commits(afterSequence, 128).filter(commit => commit.sequence <= version); if (!page.length) throw new Error("Missing research export commit page");
    events = append("events", page, events); afterSequence = page.at(-1)!.sequence;
  }
  if (history.records !== snapshot.counts.revisions || events.records !== version) throw new Error("Research export index count mismatch");
  const files = { "result.json": canonical(snapshot) + "\n", "checkpoint.json": canonical(snapshot) + "\n", "report.md": researchReport(snapshot) };
  const refs = Object.entries(files).map(([path, bytes]) => write(path, bytes));
  const manifest: ResearchManifest = { schemaVersion: 2, runId: snapshot.runId, stateVersion: version, lastCommitHash: snapshot.lastCommitHash, exports: refs, history: { ...history, throughVersion: version }, events: { ...events, throughVersion: version } };
  write("manifest.json", canonical(manifest) + "\n"); return manifest;
}
/** 只对有界摘要和链头做普通新鲜度检查；全链／全历史审计必须显式请求。 */
export function researchExportStatus(store: ResearchStore) {
  try {
    const manifest = readResearchManifest(store); if (!manifest) return { current: false, reason: "exports_missing_or_interrupted" };
    for (const ref of manifest.exports) readResearchExport(store.directory, ref);
    if (manifest.stateVersion !== store.head().stateVersion) return { current: false, stateVersion: manifest.stateVersion, reason: "export_version_behind_committed_state" };
    return { current: true, stateVersion: manifest.stateVersion, historyPages: manifest.history.pages, eventPages: manifest.events.pages };
  } catch (error) { return { current: false, reason: "export_digest_or_manifest_mismatch", diagnostic: String(error) }; }
}
export function checkpointResearch(store: ResearchStore, options: { onError?: (error: unknown) => void; schedule?: (tick: () => void, ms: number) => () => void } = {}) {
  const policy = store.readView(view => readAuthorization({ head: view.head(), get: view.get }).policy);
  let pending = false, stopped = false, work = Promise.resolve(), lifecycle = store.head().lifecycle;
  const request = () => {
    pending = true;
    work = work.then(async () => { if (!pending) return; pending = false; try { await exportResearch(store, { signal: AbortSignal.timeout(policy.cleanupTimeoutMs) }); } catch (error) { try { options.onError?.(error); } catch {} } }); return work;
  };
  const prior = store.onCommit, callback: NonNullable<ResearchStore["onCommit"]> = event => {
    try { prior?.(event); } finally { const next = store.head().lifecycle; if (next !== lifecycle) { lifecycle = next; if (!["created", "running", "pausing", "cancelling"].includes(next)) void request(); } }
  };
  store.onCommit = callback;
  const stopTimer = (options.schedule ?? ((tick, ms) => { const timer = setInterval(tick, ms); timer.unref(); return () => clearInterval(timer); }))(() => { if (!stopped) void request(); }, policy.checkpointIntervalMs);
  return { request, flush: () => work, async stop() { stopped = true; stopTimer(); if (store.onCommit === callback) store.onCommit = prior; await request(); } };
}
