import { resolve, join } from "node:path";
import { mkdirSync } from "node:fs";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { solve, demoDriverFactory } from "../dist/src/api/index.js";
import { scriptedDriver } from "../dist/src/agents/runner.js";
import { RunStore } from "../dist/src/storage/store.js";
const integer = value => ({ kind: "integer", value });
const root = resolve(process.argv[2] ?? "artifacts/new-harness-demos"); mkdirSync(root, { recursive: true });
const directory = join(root, `repair-${Date.now()}`);
const problem = { original: "实数域求 x²−1=0 全部解", variables: { x: { kind: "real" } }, quantifiers: [], assumptions: [], degeneracies: [], ambiguities: [], goal: { kind: "all", statement: "全部实根", obligations: [] }, operation: "equation", expression: { kind: "operation", op: "add", args: [{ kind: "operation", op: "power", args: [{ kind: "symbol", name: "x" }, integer("2")] }, integer("-1")] } };
const call = (name, args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" }), done = fauxAssistantMessage('{"submitted":true}');
const state = await solve({ directory, problem, driverFactory: (task, context) => {
  if (task.role === "solver") {
    const old = context.feedback.repairClaims.at(-1);
    return scriptedDriver([call("submit_candidate", { ...(old ? { revisionOf: old.id } : {}), statement: old ? "根为 -1 和 1" : "错误候选：只有根 1", derivation: [old ? "根据反例补足遗漏根并重新验根。" : "初稿只给出了一个根。"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: old ? [integer("-1"), integer("1")] : [integer("1")] }), done], `repair-${task.id}`);
  }
  if (task.role === "skeptic") return scriptedDriver([call("submit_review", { claimId: context.feedback.claimId, verdict: "accepted", checkedObligations: [], gaps: [], suggestions: ["检查是否遗漏 -1"], counterexampleEvidenceIds: [], counterexamples: [integer("-1")] }), done], `skeptic-${task.id}`);
  return demoDriverFactory(task, context);
} });
const store = new RunStore(directory, true);
try {
  const events = store.events();
  if (state.mathematicalOutcome !== "established" || state.plans.length !== 2 || !state.claims.some(c => c.parentId) || !events.some(e => e.type === "replanning_requested")) throw new Error("Repair demonstration did not complete its actual chain");
  console.log(JSON.stringify({ directory, origin: "mock_roles+real_math_worker", outcome: state.mathematicalOutcome, plans: state.plans.map(p => ({ id: p.id, version: p.version, parentId: p.parentId })), claims: state.claims.map(c => ({ id: c.id, parentId: c.parentId, validityStatus: c.validityStatus, coverage: c.coverage })), terminationReason: state.terminationReason }, null, 2));
} finally { store.close(); }
