import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord } from "../../src/domain/schemas.js";
import { parseConfig } from "../../src/runtime/config.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { executeResearchTask } from "../../src/research/execution.js";
import { readResearchNotes, recordResearchNote, recordEpochSummary } from "../../src/research/notes.js";
import { publicReference } from "../../src/research/references.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { makeResearchTask, bindResearchTask } from "../../src/research/task-identity.js";
import { submitCandidate, submitReview } from "../../src/verification/claims.js";
import { checkClaim } from "../../src/verification/gate.js";
import { invalidateResearchRecord, processResearchInvalidation, researchValidity } from "../../src/research/validity.js";
import { executeResearchRead } from "../../src/research/read.js";
import { buildResearchContext } from "../../src/research/context.js";
import { equation } from "../fixtures/problems.js";
import { researchHead, scriptedResearchDriver as scriptedDriver } from "../fixtures/research.js";

function fixture() {
  const problem = createProblem(equation, "run-notes"), branch = parseRecord("Branch", { schemaVersion: 1, id: "b", version: 1, runId: problem.runId, problemId: problem.id, assumptions: [], coverage: "pending", validityStatus: "current" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-notes-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id; head.lifecycle = "running";
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research"));
  const route = proposeResearchRoute(store, { problemId: problem.id, branchId: branch.id, goal: "核验全部根", method: "direct", parameters: {}, assumptions: [], dependsOn: [], reason: "原目标", obligation: problem.goal.obligations[0], sourceRefs: [] }).result.route;
  const identity = { epochId: "e1", routeId: route.id, planRevision: "plan-1", nodeKey: "solver" }, task = makeResearchTask(problem.runId, problem, "solver", branch, identity);
  store.transact("task_fixture", {}, tx => { tx.head.currentEpochId = "e1"; tx.put("epoch", "e1", { schemaVersion: 1, id: "e1", runId: problem.runId, problemId: problem.id, branchId: branch.id, routeId: route.id, number: 1, phase: "executing" }); tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); });
  const scope = { runId: problem.runId, problemId: problem.id, branchId: branch.id };
  return { store, task, route, problem, branch, scope };
}
test("actual Pi thinking stays out of stored attempts, notes, summaries and the returned research role result", async () => {
  const { store, task, route, problem, branch, scope } = fixture(); const secret = "PRIVATE_THINKING_SENTINEL_NOT_PUBLIC";
  try {
    const payload = { statement: "公开的一个根候选", derivation: ["公开推导 x²−1=(x−1)(x+1)"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [{ kind: "integer", value: "1" }] };
    const result = await executeResearchTask(store, task, { context: { problem, branch, task, claims: [], evidence: [], reviews: [] }, driverFactory: () => scriptedDriver([fauxAssistantMessage([{ type: "thinking", thinking: secret }, fauxToolCall("submit_candidate", payload)], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], "notes-thinking") }, value => submitCandidate(store, task, value));
    assert.equal("transcript" in result!, false); assert.ok(!JSON.stringify(result).includes(secret));
    const claimId = store.get("task", task.id)!.data.outputIds[0], sourceRefs = store.readView(view => [publicReference({ head: view.head(), get: view.get }, "claim", claimId)]);
    const note = recordResearchNote(store, { epochId: "e1", routeId: route.id, authorTaskId: task.id, category: "derivation", sourceRefs }, 1000).result;
    assert.ok(note.summary.includes(payload.derivation[0]!)); assert.equal(note.validityGeneration, 0); assert.deepEqual(note.sourceRefs, sourceRefs);
    const summary = recordEpochSummary(store, { epochId: "e1", routeId: route.id, authorTaskId: task.id, sources: [{ kind: "claim", id: claimId }, { kind: "task", id: task.id }] }, 2000).result;
    assert.ok(summary.summary.includes("确定性周期摘要")); assert.ok(summary.summary.includes(claimId)); assert.ok(!summary.summary.includes(secret));
    const matches = store.db.prepare("SELECT count(*) AS n FROM record_versions WHERE data LIKE ?").get(`%${secret}%`) as { n: number }; assert.equal(matches.n, 0);
    assert.equal(readResearchNotes(store, scope, "summary").length, 1);
    const version = store.head().stateVersion; assert.equal(recordEpochSummary(store, { epochId: "e1", routeId: route.id, authorTaskId: task.id, sources: [{ kind: "claim", id: claimId }, { kind: "task", id: task.id }] }, 5000).duplicate, true); assert.equal(store.head().stateVersion, version); store.audit();
  } finally { store.close(); }
});
test("failed public attempts produce bounded searchable notes; source versions and branch boundaries are enforced", async () => {
  const { store, task, route, problem, branch, scope } = fixture(); const directory = store.directory;
  try {
    await assert.rejects(executeResearchTask(store, task, { context: { problem, branch, task, claims: [], evidence: [], reviews: [] }, driverFactory: () => scriptedDriver([fauxAssistantMessage([fauxText("未完成")], { stopReason: "length" })], "notes-failure") }, () => {}));
    const attempt = store.list({ kind: "attempt" })[0]!, sourceRefs = store.readView(view => [publicReference({ head: view.head(), get: view.get }, "attempt", attempt.id)]);
    const input = { epochId: "e1", routeId: route.id, authorTaskId: task.id, category: "failure" as const, sourceRefs };
    assert.throws(() => recordResearchNote(store, { ...input, transcript: ["不应持久化"] } as any), /private fields/);
    assert.throws(() => recordResearchNote(store, { ...input, sourceRefs: [{ ...sourceRefs[0]!, version: 999 }] }), /source\/version/);
    recordResearchNote(store, input, 1000);
    const notes = readResearchNotes(store, scope, "failure", 2); assert.equal(notes.length, 1); assert.ok(notes[0]!.data.summary.includes("length")); assert.ok(!notes[0]!.data.summary.includes("未完成"));
    assert.throws(() => readResearchNotes(store, { ...scope, branchId: "foreign" }), /scope/); assert.throws(() => readResearchNotes(store, scope, "failure", 51), /limit/); store.audit();
  } finally { store.close(); }
  const reopened = new ResearchStore(directory);
  try { const note = readResearchNotes(reopened, scope, "failure")[0]!.data; assert.equal(note.sourceRefs[0]!.kind, "attempt"); assert.ok(note.summary.includes("length")); reopened.audit(); } finally { reopened.close(); }
});
test("withdrawal propagates through lemma notes and nested summaries; a fresh epoch can audit but cannot revive the old established lemma", async () => {
  const { store, task, route, problem, branch, scope } = fixture();
  try {
    const make = (role: "skeptic" | "verifier" | "solver", epochId: string) => {
      const identity = { epochId, routeId: route.id, planRevision: `plan-${epochId}`, nodeKey: role }, next = makeResearchTask(problem.runId, problem, role, branch, identity);
      store.transact("note_reader_fixture", {}, tx => { tx.put("task", next.id, next, 0); bindResearchTask(tx, next, identity); }); return next;
    };
    const lemma = submitCandidate(store, task, { statement: "已核验引理：存在一个根", derivation: ["代入精确验证"], conditions: [], scope: "lemma", kind: "candidate", evidenceIds: [], dependsOn: [], values: [{ kind: "integer", value: "1" }], lemmaGoal: { operation: "equation", expression: equation.expression!, goal: { kind: "one", statement: "一个根" } } });
    const skeptic = make("skeptic", "e1"), verifier = make("verifier", "e1");
    for (const reviewer of [skeptic, verifier]) submitReview(store, reviewer, { claimId: lemma.id, verdict: "accepted", checkedObligations: [], gaps: [], suggestions: [], counterexampleEvidenceIds: [] });
    assert.equal((await checkClaim(store, lemma.id, { ...scope, taskId: verifier.id, epochId: "e1", assumptions: [], allowedTools: verifier.allowedTools, seed: 1 })).accepted, true);
    const reference = (kind: "claim" | "note", id: string) => store.readView(view => publicReference({ head: view.head(), get: view.get }, kind, id));
    const note = recordResearchNote(store, { epochId: "e1", routeId: route.id, authorTaskId: task.id, category: "derivation", sourceRefs: [reference("claim", lemma.id)] }).result;
    const summary = recordEpochSummary(store, { epochId: "e1", routeId: route.id, authorTaskId: task.id, sources: [{ kind: "note", id: note.id }] }).result;
    const oldNote = store.get("note", note.id)!, oldSummary = store.get("note", summary.id)!, summaryRef = reference("note", summary.id);
    assert.ok(readResearchNotes(store, scope).every(record => record.current));
    await executeResearchRead(store, { problemId: problem.id, branchId: branch.id, query: { references: [summaryRef] } }, { ...scope, taskId: verifier.id, epochId: "e1", assumptions: [], seed: 1, allowedTools: verifier.allowedTools });
    invalidateResearchRecord(store, "claim", lemma.id, "撤回引理作为回归测试", { withdrawn: true });
    assert.ok(readResearchNotes(store, scope).every(record => !record.current));
    while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store);
    assert.throws(() => buildResearchContext(store, verifier), /Stale/);
    store.transact("next_note_epoch_fixture", {}, tx => { tx.head.currentEpochId = "e2"; tx.put("epoch", "e2", { schemaVersion: 1, id: "e2", runId: problem.runId, problemId: problem.id, branchId: branch.id, routeId: route.id, phase: "executing", number: 2 }, 0); });
    const reader = make("solver", "e2"), context = buildResearchContext(store, reader);
    assert.equal(context.claims.length, 0); assert.equal(context.research!.notes.length, 2); assert.ok(context.research!.notes.every(item => !item.current));
    const history = await executeResearchRead(store, { problemId: problem.id, branchId: branch.id, query: { references: [summaryRef] } }, { ...scope, taskId: reader.id, epochId: "e2", assumptions: [], seed: 1, allowedTools: reader.allowedTools });
    assert.equal(history.entries[0]!.current, false); assert.ok(history.entries[0]!.unavailableReason); assert.equal(history.entries[0]!.data.summary, summary.summary);
    assert.throws(() => submitCandidate(store, reader, { statement: "不可复活旧引理", derivation: [], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [lemma.id] }), /Stale|Invalid/);
    assert.deepEqual(store.get("note", note.id), oldNote); assert.deepEqual(store.get("note", summary.id), oldSummary);
    assert.equal(store.version("note", note.id, oldNote.revision)!.sha256, oldNote.sha256); store.audit();
  } finally { store.close(); }
});
