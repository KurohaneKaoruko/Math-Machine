import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, RunControl, demoDriverFactory, defaultBudget } from "../../src/api/index.js";
import { resourceSummary } from "../../src/runtime/resources.js";
import { equation } from "../fixtures/problems.js";
test("success, refutation, unresolved, budget and cancellation reports retain key semantics and redact secrets", { timeout: 15000 }, async () => {
  const secret = "canary-report-must-not-appear", old = process.env.MM_REPORT_SECRET; process.env.MM_REPORT_SECRET = secret;
  try {
    for (const outcome of ["success", "refutation", "unresolved", "budget", "cancel"]) {
      const directory = mkdtempSync(join(tmpdir(), "mm-report-")), budget = defaultBudget(), control = new RunControl();
      if (outcome === "budget") budget.global.modelRequests = 0;
      if (outcome === "cancel") control.request("cancel");
      const problem = { ...equation, original: equation.original + secret };
      if (outcome === "unresolved") { problem.operation = "prose"; problem.goal = { kind: "prove", statement: "无可执行证书的一般命题", obligations: [] }; }
      if (outcome === "refutation") { problem.variables = { x: { kind: "finite", values: ["0", "1", "2"] } }; problem.predicate = { kind: "equal", left: { kind: "symbol", name: "x" }, right: { kind: "integer", value: "0" } }; problem.operation = "predicate"; problem.goal = { kind: "disprove", statement: "反驳有限域上所有 x 都为零", obligations: [] }; }
      const state = await solve({ directory, problem, driverFactory: demoDriverFactory, maxPlanningRounds: 1, budget, control });
      const report = readFileSync(join(directory, "report.md"), "utf8");
      for (const heading of ["原问题", "假设分支", "当前结论", "证明缺口", "验证覆盖矩阵", "证据、来源与依赖", "复现信息", "资源与未知费用", "后续工作"]) assert.ok(report.includes(heading), `${outcome}:${heading}`);
      for (const file of ["result.json", "checkpoint.json", "events.jsonl", "report.md"]) assert.ok(!readFileSync(join(directory, file), "utf8").includes(secret), file);
      assert.ok(report.includes(state.lifecycle)); assert.ok(report.includes(state.mathematicalOutcome)); assert.match(report, /Mock.*不代表真实模型质量/);
      assert.equal(state.lifecycle, outcome === "cancel" ? "cancelled" : "completed");
      if (outcome === "success") assert.equal(state.mathematicalOutcome, "established");
      if (outcome === "refutation") assert.equal(state.mathematicalOutcome, "refuted");
      if (["unresolved", "budget", "cancel"].includes(outcome)) assert.notEqual(state.mathematicalOutcome, "established");
    }
  } finally { if (old === undefined) delete process.env.MM_REPORT_SECRET; else process.env.MM_REPORT_SECRET = old; }
});
test("resource summaries expose unknown live tokens/bills rather than treating placeholders as zero", () => {
  const summary = resourceSummary({ attempts: [{ id: "unknown-live", kind: "model", origin: "live", usageKnown: false, reservedCostUsd: null }], ledger: { reservations: [] } });
  assert.equal(summary.providerTokens, null); assert.equal(summary.billedCostUsd, null); assert.equal(summary.estimatedCostUsd, null); assert.equal(summary.reservedCostUpperUsd, null);
});
