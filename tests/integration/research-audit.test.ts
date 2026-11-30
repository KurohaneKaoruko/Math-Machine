import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { researchEngineFixture } from "../fixtures/research-engine.js";
import { exportResearch, readResearchExport } from "../../src/research/exports.js";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
import { runFormat } from "../../src/storage/format.js";

for (const schemaVersion of [1, 2]) test(`audit script dispatches schema ${schemaVersion} and refuses corruption without downgrade`, async () => {
  let directory: string;
  if (schemaVersion === 1) { directory = mkdtempSync(join(tmpdir(), "mm-audit-bounded-")); await solve({ directory, problem: { ...equation, variables: { x: { kind: "unspecified" } } }, driverFactory: demoDriverFactory }); }
  else { const { store } = researchEngineFixture(); directory = store.directory; try { await exportResearch(store); } finally { store.close(); } }
  assert.equal(runFormat(directory), schemaVersion);
  const audit = () => spawnSync(process.execPath, ["scripts/audit-run.mjs", directory], { encoding: "utf8" });
  const good = audit(); assert.equal(good.status, 0, good.stderr); assert.equal(JSON.parse(good.stdout).schemaVersion, schemaVersion);
  writeFileSync(join(directory, "result.json"), '{"tampered":true}'); const bad = audit(); assert.notEqual(bad.status, 0); assert.equal(bad.stdout, ""); assert.match(bad.stderr, /digest|mismatch/i);
});
test("unknown schema is rejected read-only, while continuous summaries, shard events and audit receipts redact secrets and private thinking", async () => {
  const secret = "fixture-never-public-credential"; process.env.MM_FIXTURE_SECRET = secret;
  const { store } = researchEngineFixture(); delete process.env.MM_FIXTURE_SECRET;
  try {
    store.transact("redaction_fixture", { message: `Bearer ${secret}`, thinking: "private-hidden-chain" }, tx => tx.put("scope_status", "redaction", { runId: tx.head.runId, error: secret, thinking: "private-hidden-chain" }, 0));
    const manifest = await exportResearch(store);
    const readAll = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? readAll(join(directory, entry.name)) : /\.(json|md)$/.test(entry.name) ? [readFileSync(join(directory, entry.name), "utf8")] : []);
    for (const text of readAll(store.directory)) { assert.equal(text.includes(secret), false); assert.equal(text.includes("private-hidden-chain"), false); }
    for (const ref of manifest.exports) readResearchExport(store.directory, ref);
    const result = spawnSync(process.execPath, ["scripts/audit-run.mjs", store.directory], { encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.includes(secret), false);
    store.db.exec("PRAGMA user_version=99"); assert.throws(() => runFormat(store.directory), /Unsupported run schema 99/);
    const version = store.head().stateVersion; const failed = spawnSync(process.execPath, ["scripts/audit-run.mjs", store.directory], { encoding: "utf8" }); assert.notEqual(failed.status, 0); assert.equal(failed.stdout, ""); assert.equal(store.head().stateVersion, version);
  } finally { store.close(); }
});
