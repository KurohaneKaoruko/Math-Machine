import { randomUUID } from "node:crypto";
import { WorkbenchStore } from "../storage/workbench-store.js";
import type { ResearchDocument, ResearchDocumentVersion, VerificationState } from "./workbench-schemas.js";
import { exportDocumentJson, exportDocumentMarkdown, type DocumentExportView } from "./document-exports.js";

export interface CreateDocumentInput {
  workspaceId: string;
  sessionId?: string | null;
  title: string;
  body: string;
  sections?: ResearchDocumentVersion["sections"];
  author?: string;
  evidenceIds?: string[];
  citationIds?: string[];
}

export interface ReviseDocumentInput {
  expectedVersion: number;
  body: string;
  sections?: ResearchDocumentVersion["sections"];
  title?: string;
  author?: string;
  evidenceIds?: string[];
  citationIds?: string[];
  verificationState?: VerificationState;
}

export class ResearchDocumentManager {
  constructor(private readonly store: WorkbenchStore) {}

  create(input: CreateDocumentInput) {
    this.validateAssociations(input.workspaceId, input.evidenceIds ?? [], input.citationIds ?? []);
    for (const section of input.sections ?? []) this.validateAssociations(input.workspaceId, section.evidenceIds, section.citationIds);
    return this.store.createDocument({ ...input, id: `document-${randomUUID()}` });
  }

  get(documentId: string, version?: number): DocumentExportView {
    const document = this.store.getDocument(documentId);
    if (!document) throw new Error("Research document not found");
    const storedVersion = this.store.getDocumentVersion(documentId, version);
    if (!storedVersion) throw new Error("Research document version not found");
    const evidenceIds = new Set([...(storedVersion.evidenceIds ?? []), ...(storedVersion.sections ?? []).flatMap(section => section.evidenceIds)]);
    const evidence = [...evidenceIds].map(id => this.store.getEvidence(id)).filter((item): item is NonNullable<typeof item> => item !== null);
    const citationIds = new Set([...(storedVersion.citationIds ?? []), ...(storedVersion.sections ?? []).flatMap(section => section.citationIds)]);
    const citations = [...citationIds].map(id => this.store.getCitation(id)).filter((item): item is NonNullable<typeof item> => item !== null);
    const needsReverification = evidence.some(item => ["stale", "failed", "unavailable"].includes(item.verificationState));
    const staleEvidenceIds = new Set(evidence.filter(item => ["stale", "failed", "unavailable"].includes(item.verificationState)).map(item => item.id));
    const current = needsReverification ? {
      ...storedVersion,
      verificationState: "stale" as const,
      ...(storedVersion.sections ? { sections: storedVersion.sections.map(section => section.evidenceIds.some(id => staleEvidenceIds.has(id)) ? { ...section, verificationState: "stale" as const } : section) } : {}),
    } : storedVersion;
    return { document: { ...document, version: current.version, verificationState: needsReverification ? "stale" : current.verificationState }, version: current, evidence, citations, needsReverification };
  }

  list(workspaceId: string) { return this.store.listDocuments(workspaceId); }

  revise(documentId: string, input: ReviseDocumentInput) {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new Error("研究文档期望版本无效");
    const current = this.get(documentId);
    this.validateAssociations(current.document.workspaceId, input.evidenceIds ?? [], input.citationIds ?? []);
    for (const section of input.sections ?? []) this.validateAssociations(current.document.workspaceId, section.evidenceIds, section.citationIds);
    return this.store.reviseDocument(documentId, input.expectedVersion, input);
  }

  append(documentId: string, input: { expectedVersion: number; body: string; author?: string; evidenceIds?: string[]; citationIds?: string[] }) {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new Error("研究文档期望版本无效");
    if (typeof input.body !== "string" || !input.body.trim()) throw new Error("追加内容不能为空");
    const current = this.get(documentId);
    this.validateAssociations(current.document.workspaceId, input.evidenceIds ?? [], input.citationIds ?? []);
    const evidenceIds = [...new Set([...current.version.evidenceIds, ...(input.evidenceIds ?? [])])];
    const citationIds = [...new Set([...current.version.citationIds, ...(input.citationIds ?? [])])];
    const sections = current.version.sections ? [
      ...current.version.sections,
      { id: `append-${current.version.version + 1}`, body: input.body, evidenceIds: input.evidenceIds ?? [], citationIds: input.citationIds ?? [], verificationState: "unverified" as const },
    ] : undefined;
    return this.store.reviseDocument(documentId, input.expectedVersion, {
      body: current.version.body ? `${current.version.body}\n\n${input.body}` : input.body,
      author: input.author,
      ...(sections ? { sections } : {}),
      evidenceIds,
      citationIds,
      verificationState: "unverified",
    });
  }

  private validateAssociations(workspaceId: string, evidenceIds: string[], citationIds: string[]) {
    for (const id of evidenceIds) {
      const evidence = this.store.getEvidence(id);
      if (!evidence || evidence.workspaceId !== workspaceId) throw new Error("Research evidence is missing or belongs to another workspace");
    }
    for (const id of citationIds) {
      const citation = this.store.getCitation(id);
      if (!citation || this.store.getCitationWorkspaceId(id) !== workspaceId) throw new Error("Research citation is missing or belongs to another workspace");
    }
  }

  versions(documentId: string): ResearchDocumentVersion[] { return this.store.listDocumentVersions(documentId); }

  export(documentId: string, version?: number, format: "json" | "markdown" = "json") {
    const view = this.get(documentId, version);
    const output = format === "markdown" ? exportDocumentMarkdown(view) : exportDocumentJson(view);
    return this.store.sanitize(output) as string;
  }

  archive(documentId: string, expectedVersion: number) {
    const current = this.get(documentId).document;
    if (current.version !== expectedVersion) throw new Error("研究文档版本已变化");
    const latest = this.get(documentId).version;
    return this.store.reviseDocument(documentId, expectedVersion, { body: latest.body, title: current.title, author: current.author, sections: latest.sections, evidenceIds: latest.evidenceIds, citationIds: latest.citationIds, verificationState: latest.verificationState });
  }
}
