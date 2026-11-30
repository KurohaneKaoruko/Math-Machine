import type { PublicReference } from "../domain/research.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { inPublicScope, type PublicScope, type PublicSourceView } from "./references.js";
import { researchValidity } from "./validity.js";

/** 限额、递归核对摘要来源；索引正文永不提升结论等级，版本改变或依赖屏障立即使其不可用。 */
export function publicSourceStatus(view: PublicSourceView, ref: PublicReference, scope: PublicScope, maximum = 128) {
  let remaining = maximum; const active = new Set<string>(), checked = new Set<string>();
  const visit = (source: PublicReference): string | null => {
    const key = `${source.kind}/${source.id}/${source.version}`;
    if (checked.has(key)) return null;
    if (active.has(key)) return "cyclic_public_sources";
    if (--remaining < 0) return "public_source_capacity";
    if (source.validityGeneration !== view.head.validityGeneration || researchValidity(view).pendingJobs) return "stale_validity_generation";
    const record = view.get(source.kind, source.id), data = record?.data;
    if (!record || record.revision !== source.version || record.sha256 !== source.sha256 || !inPublicScope(data, source.kind, scope)) return "source_version_or_scope_changed";
    if (["stale", "withdrawn"].includes(data.validityStatus)) return "source_withdrawn_or_stale";
    if (source.kind === "task" && view.get("scope_status", domainMetadataId("staleTask", source.id))?.data.value === true) return "stale_source_task";
    if (source.kind === "review") {
      const claim = view.get("claim", data.claimId)?.data;
      if (!claim || claim.version !== data.claimVersion || claim.validityStatus !== "current") return "stale_review_target";
    }
    if (source.kind === "note") {
      if (view.get("scope_status", domainMetadataId("staleNote", source.id))?.data.value === true || data.validityGeneration !== view.head.validityGeneration || !Array.isArray(data.sourceRefs) || !data.sourceRefs.length) return "stale_or_unverifiable_note";
      active.add(key);
      for (const nested of data.sourceRefs) { const reason = visit(nested); if (reason) return reason; }
      active.delete(key);
    }
    checked.add(key); return null;
  };
  const reason = visit(ref); return { current: reason === null, unavailableReason: reason };
}
