import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("default test tiers exclude endurance and all live entrypoints; explicit live research and wallclock remain independently gated", () => {
  const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
  assert.equal(scripts.test, "npm run test:unit && npm run test:mock && npm run test:integration");
  const select = (tier: string): string[] => { const result = spawnSync(process.execPath, ["scripts/test-tier.mjs", tier, "--list"], { encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); const value = JSON.parse(result.stdout); assert.equal(value.executed, false); return value.files; };
  for (const tier of ["unit", "mock", "integration"]) assert.ok(select(tier).every(file => !file.includes("/endurance/") && !file.includes("/live/")));
  assert.equal(select("endurance").length, 2); assert.deepEqual(select("live-research"), ["dist/tests/live/research-provider.test.js"]); assert.deepEqual(select("live"), ["dist/tests/live/provider.test.js"]);
  assert.ok(!scripts["test:wallclock"].includes("--run"));
});
