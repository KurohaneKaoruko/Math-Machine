import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { equation } from "../fixtures/problems.js";
const integer = (n: number) => ({ kind: "integer", value: String(n) });
const x = { kind: "symbol", name: "x" };
const call = (name: string, args: any) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const done = fauxAssistantMessage('{"submitted":true}');
test("missing zero-parameter solutions trigger Planner feedback, a new plan and a separately reviewed claim revision", async () => {
  const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-replan-")), problem: { ...equation, original: "实参数 a，求 a*x=0 全部实解", parameters: { a: { kind: "real" } }, expression: { kind: "operation", op: "multiply", args: [{ kind: "symbol", name: "a" }, { kind: "symbol", name: "x" }] } }, driverFactory: (task, context) => {
    if (task.role !== "solver") return demoDriverFactory(task, context);
    const zero = context.problem.parameterAssumptions!.a === "zero", feedback = context.feedback as any, old = feedback.repairClaims.at(-1);
    return scriptedDriver([call("submit_candidate", { ...(old ? { revisionOf: old.id } : {}), statement: old ? "修复零参数退化：任意实数" : "初始候选 x=0", derivation: [old ? "明确区分 a=0 的退化情形。" : "暂未处理恒等零的完整性。"], conditions: context.branch.assumptions, scope: "original_goal", kind: "candidate", dependsOn: [], evidenceIds: [], values: zero && old ? [] : [integer(0)], solutionKind: zero && old ? "all_except" : "finite" }), done], `replan-${task.id}`);
  } });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, "established");
  const revised = state.claims.find((c: any) => c.parentId); assert.ok(revised); assert.equal(revised.version, 2);
  const old = state.claims.find((c: any) => c.id === revised.parentId); assert.equal(old.validityStatus, "stale");
  assert.match(old.derivation[0], /暂未处理/); assert.equal(old.reviewIds.length, 2); assert.equal(revised.reviewIds.length, 2);
  const plans = state.plans.filter((p: any) => p.branchId === revised.branchId); assert.equal(plans.length, 2); assert.equal(plans[1].parentId, plans[0].id);
});
test("a certified scoped lemma is shared through a DAG dependency without completing the original goal on its own", async () => {
  let shared = false;
  const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-lemma-")), problem: equation, driverFactory: (task, context) => {
    if (task.role === "orchestrator") return scriptedDriver([call("submit_plan", { reason: "先证明引理再使用", nodes: ["lemma", "finish"].map(key => ({ key, role: "solver", goal: key, dependsOn: key === "finish" ? ["lemma"] : [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "可检查结果" })) }), done], "lemma-planner");
    if (task.role !== "solver") return demoDriverFactory(task, context);
    const lemma = context.claims.find(c => c.scope === "lemma");
    if (task.goal === "finish") { assert.equal(lemma?.kind, "established"); assert.ok(context.lemmaGoals[lemma!.id]); shared = true; }
    const base = { statement: task.goal, derivation: ["公开推导"], conditions: [], kind: "candidate", evidenceIds: [], dependsOn: task.goal === "finish" ? [lemma!.id] : [] };
    return scriptedDriver([call("submit_candidate", task.goal === "lemma" ? { ...base, scope: "lemma", lemmaGoal: { operation: "identity", expression: { kind: "operation", op: "multiply", args: [x, x] }, rhs: { kind: "operation", op: "power", args: [x, integer(2)] }, goal: { kind: "prove", statement: "x*x=x²" } } } : { ...base, scope: "original_goal", values: [integer(-1), integer(1)] }), done], `lemma-${task.goal}`);
  } });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, "established"); assert.equal(shared, true);
  assert.equal(state.claims.filter((c: any) => c.kind === "established").length, 2);
});
