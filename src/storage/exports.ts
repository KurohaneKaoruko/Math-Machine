import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { RunStore, canonical, digest } from "./store.js";
import { atomicWrite, safePath, type ArtifactRef } from "./artifacts.js";
import { ArtifactStore } from "./artifacts.js";
import { RunLock } from "./lock.js";
import { fault } from "../runtime/fault.js";
import { resourceSummary } from "../runtime/resources.js";
import { configuration } from "../runtime/recovery.js";

export function reportFor(state: any): string {
  const section = (heading: string, value: unknown) => `\n## ${heading}\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\n`;
  return `# 数学运行报告\n\n运行：${state.runId}；状态版本：${state.stateVersion}\n\n工程状态：${state.lifecycle}；数学结果：${state.mathematicalOutcome}；终止原因：${state.terminationReason ?? "尚未终止"}。\n\n来源：${[...new Set((state.roleSessions ?? []).map((s: any) => s.origin))].join(", ") || "未发起模型请求"}。Mock 仅验证工作流，不代表真实模型质量。独立模型意见不是数学证明。\n`
    + section("原问题与解释版本", state.problems)
    + section("假设分支与覆盖", state.branches)
    + section("当前结论、验证范围与证明缺口", state.claims.filter((c: any) => c.validityStatus === "current"))
    + section("修订、撤回与失效历史（不是当前结论）", state.claims.filter((c: any) => c.validityStatus !== "current"))
    + ["established", "observation", "conjecture", "open_question", "candidate"].map(kind => section(`结果分类：${kind}`, state.claims.filter((c: any) => c.kind === kind && c.validityStatus === "current"))).join("")
    + section("等价改写、边界探索、实验与后续方向", state.researchEntries ?? [])
    + section("答案", state.answers ?? {})
    + section("独立审查与修复建议", state.reviews)
    + section("原命题的独立复核反例", state.refutations ?? [])
    + section("证据、来源与依赖", state.evidence)
    + section("验证覆盖矩阵", state.claims.map((c: any) => ({ claimId: c.id, version: c.version, scope: c.scope, conditions: c.conditions, validityStatus: c.validityStatus, verificationMethod: c.verificationMethod, coverage: c.coverage, reviewStatus: c.reviewStatus, evidenceIds: c.evidenceIds, dependsOn: c.dependsOn })))
    + section("任务与执行状态", state.tasks)
    + section("资源与未知费用", resourceSummary(state))
    + section("实际执行、费用来源与保留预留", { attempts: state.attempts, ledger: state.ledger ?? null, clock: state.clock ?? null, deadline: state.deadline ?? null })
    + section("复现信息与后续工作", { identity: state.identity, seed: state.seed, config: state.config ?? null, runtimeConfiguration: configuration(state), roleModels: state.roleSessions, inputDigest: state.inputDigest, originalTextDigest: state.originalInput?.sha256 ?? null, publicInputRedacted: state.originalInput ? digest(state.originalInput.text) !== state.originalInput.sha256 : null, reproduction: state.reproduction ?? { command: `math-machine ${state.problems[0]?.mode ?? "solve"} --problem-file <公开问题JSON> --config <相同配置JSON> --json`, note: "从本报告原问题版本提取输入，使用相同 seed／版本／配置新建运行；API 自定义 driverFactory 需原消费者代码。Mock 不是模型推理复现；秘密被脱敏时无法由公开产物还原。" }, nextSteps: state.nextSteps ?? ["检查所有 missingObligations 和未覆盖分支；超出证书能力的证明需人工或实际证明内核复核。", "预算终止保留部分结果；暂停才可恢复，取消／完成后需新建运行。"] });
}

/** manifest 最后写入，消费者检查其中所有摘要及 stateVersion 后才能称为当前导出。 */
export function exportRun(store: RunStore, options: { signal?: AbortSignal } = {}) {
  options.signal?.throwIfAborted();
  const state = store.snapshot(), stateVersion = state.stateVersion;
  const files: Record<string, string> = {
    "result.json": canonical(store.sanitize(state)) + "\n",
    "checkpoint.json": canonical(store.sanitize(state)) + "\n",
    "report.md": reportFor(store.sanitize(state)),
    "events.jsonl": [canonical({ type: "export_snapshot", schemaVersion: 1, runId: state.runId, stateVersion }), ...store.events().map(e => canonical(e))].join("\n") + "\n",
  };
  const exports: ArtifactRef[] = [];
  for (const [path, bytes] of Object.entries(files)) {
    options.signal?.throwIfAborted();
    atomicWrite(store.directory, path, bytes);
    if (path === "report.md") fault("report_export");
    exports.push({ path, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: Buffer.byteLength(bytes) });
  }
  const manifest = { schemaVersion: 1, runId: state.runId, stateVersion, artifacts: state.artifacts ?? [], exports };
  options.signal?.throwIfAborted();
  atomicWrite(store.directory, "manifest.json", canonical(manifest) + "\n");
  return manifest;
}

export function rebuildRunExports(directory: string) {
  const lock = new RunLock(directory), store = new RunStore(directory, true);
  try { store.verify(); new ArtifactStore(directory).verifyAll(store.snapshot().artifacts); return exportRun(store); }
  finally { store.close(); lock.release(); }
}

export function exportStatus(store: RunStore) {
  try {
    const state = store.snapshot();
    const manifest = JSON.parse(readFileSync(safePath(store.directory, "manifest.json"), "utf8"));
    if (manifest.stateVersion !== state.stateVersion) return { current: false, reason: "export_version_behind_committed_state" };
    if (manifest.schemaVersion !== 1 || manifest.runId !== state.runId || !Array.isArray(manifest.exports) || digest(manifest.exports.map((r: any) => r.path).sort()) !== digest(["checkpoint.json", "events.jsonl", "report.md", "result.json"])) return { current: false, reason: "invalid_export_manifest" };
    new ArtifactStore(store.directory).verifyAll(manifest.artifacts);
    if (digest(manifest.artifacts) !== digest(state.artifacts ?? [])) return { current: false, reason: "artifact_manifest_mismatch" };
    for (const ref of manifest.exports) {
      const bytes = readFileSync(safePath(store.directory, ref.path));
      if (bytes.length !== ref.bytes || createHash("sha256").update(bytes).digest("hex") !== ref.sha256) return { current: false, reason: "export_digest_mismatch" };
      if (["result.json", "checkpoint.json"].includes(ref.path) && digest(JSON.parse(bytes.toString("utf8"))) !== digest(state)) return { current: false, reason: "export_snapshot_mismatch" };
      if (ref.path === "events.jsonl") {
        const [header, ...events] = bytes.toString("utf8").trim().split("\n").map(line => JSON.parse(line));
        if (header?.type !== "export_snapshot" || header.runId !== state.runId || header.stateVersion !== state.stateVersion || digest(events) !== digest(store.events())) return { current: false, reason: "export_event_version_mismatch" };
      }
    }
    return { current: true, stateVersion: manifest.stateVersion };
  } catch { return { current: false, reason: "exports_missing_or_interrupted" }; }
}
