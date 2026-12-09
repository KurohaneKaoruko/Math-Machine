import test from "node:test";
import assert from "node:assert/strict";
import { parseWorkbenchRecord, ResearchEvidenceSchema, ResearchWorkspaceSchema, WorkbenchSessionSchema } from "../../src/research/workbench-schemas.js";
import { compile } from "@earendil-works/pi-schema";

const workspace = {
  schemaVersion: 1, id: "workspace-1", title: "素数研究", goal: "研究素数分布", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
  status: "draft", planVersion: 1, taskIds: [], evidenceIds: [], documentIds: [], citationIds: [],
  budget: { maxTasks: 8, maxConcurrent: 2, maxTurnsPerTask: 8, maxTimeMs: 60_000 }, stopReason: null,
};

test("workbench schemas accept bounded records and reject unknown fields", () => {
  assert.equal(compile(ResearchWorkspaceSchema).check(workspace), true);
  assert.equal(compile(WorkbenchSessionSchema).check({
    schemaVersion: 1, id: "session-1", workspaceId: "workspace-1", createdAt: "now", updatedAt: "now", model: "fixture", provider: "fixture", messageCount: 0, active: false, verificationState: "unverified", citationIds: [],
  }), true);
  assert.equal(compile(ResearchWorkspaceSchema).check({ ...workspace, unexpected: true }), false);
  assert.equal(compile(ResearchWorkspaceSchema).check({ ...workspace, goal: "" }), false);
});

test("workbench record parser returns a clone and enforces digest shape", () => {
  const evidence = {
    schemaVersion: 1, id: "evidence-1", workspaceId: "workspace-1", sourceTaskId: "task-1", kind: "calculation", toolId: "math_calculate", toolVersion: "1.0.0",
    inputDigest: "a".repeat(64), result: { value: 42 }, verificationState: "computed", createdAt: "now", artifactDigest: null, citationIds: [],
  };
  const parsed = parseWorkbenchRecord("ResearchEvidence", evidence);
  assert.deepEqual(parsed, evidence);
  assert.notEqual(parsed, evidence);
  assert.throws(() => parseWorkbenchRecord("ResearchEvidence", { ...evidence, inputDigest: "bad" }), /ResearchEvidence/);
  assert.equal(compile(ResearchEvidenceSchema).check(evidence), true);
});
