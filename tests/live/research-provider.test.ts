import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

test("continuous live research has a separate explicit finite-spend gate and records actual provider, worker and unknown accounting", { timeout: 600000 }, t => {
  const parent = mkdtempSync(join(tmpdir(), "mm-live-research-check-"));
  const result = spawnSync(process.execPath, ["scripts/live-research-acceptance.mjs", join(parent, "acceptance")], { encoding: "utf8", timeout: 590000 });
  assert.equal(result.error, undefined); const report = JSON.parse(result.stdout);
  if (report.status === "blocked") { assert.equal(report.liveValidated, false); assert.equal(report.actualProviderRequests, 0); t.skip(`未执行真实长程模型：${report.reason}`); return; }
  assert.equal(result.status, 0, result.stderr); assert.equal(report.liveValidated, true); assert.ok(report.actualProviderRequests > 0); assert.ok(report.actualWorkerExecutions > 0); assert.ok(Array.isArray(report.unknownReservations)); t.diagnostic(`真实长程模型记录：${report.root}`);
});
