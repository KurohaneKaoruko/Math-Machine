import test from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { runRoleTask, projectContext } from "../../src/agents/roles.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import type { Role } from "../../src/domain/schemas.js";

test("four real Pi instances have separate contexts, original problem and role-specific native submissions", async () => {
  const ids = new Set<string>(), contexts: any[] = [];
  const problem: any = { id: "p1", original: "原问题", version: 1 };
  const branch: any = { id: "b1", problemId: "p1" };
  for (const role of ["orchestrator", "solver", "skeptic", "verifier"] as Role[]) {
    const task: any = { id: `task-${role}`, runId: "r1", problemId: "p1", branchId: "b1", role };
    const payload: any = role === "orchestrator" ? { reason: "简单计划", nodes: [{ key: "solve", role: "solver", goal: "求解", dependsOn: [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "候选" }] }
      : role === "solver" ? { statement: "候选", derivation: ["公开推导"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [] }
      : { claimId: "c1", verdict: "inconclusive", checkedObligations: [], gaps: ["缺少证书"], suggestions: [], counterexampleEvidenceIds: [] };
    let count = 0;
    const result = await runRoleTask({ context: { problem, branch, task, claims: [], evidence: [], reviews: [], transcript: "private-history" } as any,
      driver: scriptedDriver([(context) => { contexts.push(JSON.stringify(context)); return fauxAssistantMessage([fauxToolCall(role === "orchestrator" ? "submit_plan" : role === "solver" ? "submit_candidate" : "submit_review", payload)], { stopReason: "toolUse" }); }, fauxAssistantMessage('{"submitted":true}')], `role-${role}`),
      submit: () => { count++; return { id: `output-${role}` }; },
    });
    assert.equal(count, 1); ids.add(result.instanceId);
  }
  assert.equal(ids.size, 4);
  assert.ok(contexts.every(c => c.includes("原问题") && !c.includes("private-history")));
  assert.throws(() => projectContext({ problem, branch, task: { problemId: "other" } } as any), /scope/);
});
