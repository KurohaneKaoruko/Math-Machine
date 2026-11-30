import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { equation } from "../fixtures/problems.js";
test("independent Pi routes cross a real barrier while dependency nodes wait and transcripts remain isolated", { timeout: 10000 }, async () => {
  let entered = 0, completed = 0, open!: () => void; const barrier = new Promise<void>(resolve => open = resolve);
  const started: string[] = [];
  const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-parallel-")), problem: equation, driverFactory: (task, context) => {
    const call = (name: string, args: any) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
    const done = fauxAssistantMessage('{"submitted":true}');
    if (task.role === "orchestrator") return scriptedDriver([call("submit_plan", { reason: "两条并行路线和一个依赖", nodes: ["left", "right", "after"].map(key => ({ key, role: "solver", goal: key, dependsOn: key === "after" ? ["left", "right"] : [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "独立候选" })) }), done], "parallel-planner");
    if (task.role !== "solver") return demoDriverFactory(task, context);
    return scriptedDriver([async transcript => {
      started.push(task.goal);
      if (task.goal === "after") assert.equal(completed, 2);
      else { if (++entered === 2) open(); await barrier; completed++; }
      const text = JSON.stringify(transcript);
      assert.ok(!text.includes(`private-${task.goal === "left" ? "right" : "left"}`));
      return call("submit_candidate", { statement: `公开候选-${task.goal}`, derivation: [], conditions: [], scope: "original_goal", kind: "candidate", dependsOn: [], evidenceIds: [], values: [{ kind: "integer", value: "-1" }, { kind: "integer", value: "1" }] });
    }, done], `private-${task.goal}`);
  } });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(entered, 2); assert.equal(started.at(-1), "after");
  assert.equal(state.claims.length, 3); assert.equal(state.roleSessions.filter((s: any) => s.role === "solver").length, 3);
});
