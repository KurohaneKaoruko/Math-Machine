import { redactor } from "../storage/redaction.js";
import type { ResearchDocument, ResearchDocumentVersion, ResearchEvidence, ResearchCitation } from "./workbench-schemas.js";

export interface DocumentExportView {
  document: ResearchDocument;
  version: ResearchDocumentVersion;
  evidence: ResearchEvidence[];
  citations: ResearchCitation[];
  needsReverification: boolean;
}
const MAX_EXPORT_BYTES = 8 * 1024 * 1024;

function boundedExport(value: string) {
  if (Buffer.byteLength(value, "utf8") > MAX_EXPORT_BYTES) throw new Error("Research document export exceeds the configured size limit");
  return value;
}

function scrubPaths(value: string) {
  return value
    .replace(/(^|[\s("'=,])\/(?:[^\s`"'<>:]+\/)*[^\s`"'<>:]+/g, "$1[REDACTED_PATH]")
    .replace(/[A-Za-z]:\\[^\s`"']+/g, "[REDACTED_PATH]");
}

function clean(value: unknown): unknown {
  const sanitized = redactor([], process.env, { truncatePublicText: false })(value) as any;
  const visit = (input: any, key = ""): any => {
    if (/(?:path|directory|executable|workingDir|cwd|projectRoot|root|api.?key|authorization|password|secret|credential|access.?token|refresh.?token|signature|environment|env(?:ironment)?(?:vars?)?|thinking|reasoning|chain.?of.?thought|internal.?thought)/i.test(key)) return undefined;
    if (typeof input === "string") return scrubPaths(input);
    if (Array.isArray(input)) return input.map(item => visit(item)).filter(item => item !== undefined);
    if (input && typeof input === "object") return Object.fromEntries(Object.entries(input).flatMap(([name, item]) => { const next = visit(item, name); return next === undefined ? [] : [[name, next]]; }));
    return input;
  };
  return visit(sanitized);
}

export function exportDocumentJson(view: DocumentExportView) {
  return boundedExport(JSON.stringify(clean({ schemaVersion: 1, document: view.document, version: view.version, evidence: view.evidence, citations: view.citations, needsReverification: view.needsReverification }), null, 2));
}

export function exportDocumentMarkdown(view: DocumentExportView) {
  const document = clean(view.document) as ResearchDocument, version = clean(view.version) as ResearchDocumentVersion, evidence = clean(view.evidence) as ResearchEvidence[], citations = clean(view.citations) as ResearchCitation[];
  const sections = version.sections?.length ? version.sections.map(section => `### ${section.id}\n\n${section.body}\n\n关联证据：${section.evidenceIds.join(", ") || "无"}\n关联引用：${section.citationIds.join(", ") || "无"}\n验证状态：${section.verificationState}`).join("\n\n") : version.body;
  const citationLines = citations.map(citation => `- ${citation.title}（${citation.authors.join(", ")}${citation.year ? `, ${citation.year}` : ""}）\n  - provider: ${citation.provider}; stableId: ${citation.stableId}; status: ${citation.contentStatus}${citation.url ? `; URL: ${citation.url}` : ""}`).join("\n");
  const evidenceLines = evidence.map(item => `- ${item.id}: ${item.kind}; tool ${item.toolId}@${item.toolVersion}; input ${item.inputDigest}; verification ${item.verificationState}`).join("\n");
  return boundedExport(`# ${document.title}\n\n版本 ${document.version}；状态 ${document.status}；验证状态 ${document.verificationState}${view.needsReverification ? "；需要重新验证" : ""}。\n\n## 正文\n\n${sections}\n\n## 来源\n\n${citationLines || "无"}\n\n## 证据边界\n\n${evidenceLines || "无"}\n\n> 本导出不包含运行时凭据、隐藏思维链或内部路径。计算证据、文献内容和 Lean 结果只在各自绑定的输入与环境范围内有效。\n`);
}
