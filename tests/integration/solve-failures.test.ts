import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { solve } from "../../src/api/index.js";
import { demoDriverFactory } from "../../src/agents/mock.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { equation } from "../fixtures/problems.js";
import { RunStore } from "../../src/storage/store.js";

test("candidate, worker and malformed role failures retain partial auditable state, never a mathematical refutation", async () => {
  for (const failure of ["candidate", "tool", "output", "agent_end"]) {
    const directory = mkdtempSync(join(tmpdir(), "mm-partial-"));
    const state = await solve({ directory, problem: equation, driverFactory: (task, context) => {
      if (task.role !== "solver") return demoDriverFactory(task, context);
      const candidate: any = { statement: "伪造引用", derivation: [], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: ["nonexistent"], dependsOn: [] };
      const responses = failure === "candidate" ? [fauxAssistantMessage([fauxToolCall("submit_candidate", candidate)], { stopReason: "toolUse" }), fauxAssistantMessage('{"submitted":true}')]
        : failure === "tool" ? [fauxAssistantMessage([fauxToolCall("math_calculate", { problemId: task.problemId, branchId: task.branchId, request: { operation: "evaluate", expression: { kind: "symbol", name: "x" } } })], { stopReason: "toolUse" }), fauxAssistantMessage('{"submitted":true}')]
        : failure === "output" ? [fauxAssistantMessage("{"), fauxAssistantMessage("{")]
        : [fauxAssistantMessage('{"submitted":true}')];
      return scriptedDriver(responses, `failure-${failure}`);
    } });
    assert.equal(state.lifecycle, "failed"); assert.equal(state.mathematicalOutcome, "unresolved");
    assert.equal(state.acceptedClaimIds.length, 0); assert.equal(state.claims.length, 0);
    assert.ok(state.tasks.some((t: any) => t.executionStatus === "failed"));
    if (failure === "tool") assert.equal(state.attempts.find((a: any) => a.kind === "math_tool")?.executionStatus, "failed");
    const store = new RunStore(directory, true); store.verify();
    if (failure === "candidate") assert.ok(store.events().some(e => e.type === "role_submission_rejected"));
    store.close(); assert.ok(existsSync(join(directory, "report.md")));
  }
});
