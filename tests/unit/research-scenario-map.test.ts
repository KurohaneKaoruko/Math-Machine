import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const mapping = JSON.parse(readFileSync("evaluation/scenario-map.json", "utf8")) as Record<string, string>;
function scenarios(change: string) {
  const root = `openspec/changes/${change}/specs`;
  return readdirSync(root).flatMap(capability => [...readFileSync(join(root, capability, "spec.md"), "utf8").matchAll(/^#### Scenario: (.+)$/gm)].map(m => m[1]!));
}
test("the original 52 scenarios retain their existing evidence references", () => {
  const titles = scenarios("rebuild-pi-math-agent-harness"); assert.equal(titles.length, 52);
  for (const title of titles) {
    assert.ok(mapping[title], title); assert.ok(!mapping[title]!.startsWith("计划:"), title);
    if (mapping[title]!.startsWith("tests/")) assert.ok(existsSync(mapping[title]!), mapping[title]);
  }
});
test("all 47 continuous research scenarios reference existing executable tests, not unimplemented planned placeholders", () => {
  const titles = scenarios("enable-continuous-math-research"); assert.equal(titles.length, 47);
  assert.equal(new Set(titles).size, titles.length);
  for (const title of titles) {
    const target = mapping[title]; assert.ok(target, title);
    assert.match(target, /^tests\/(?:unit|integration|endurance|live)\/[a-z-]+\.test\.ts$/, title);
    assert.ok(existsSync(target), `${title}: concrete evidence must exist`);
  }
  assert.equal(Object.keys(mapping).length, 99);
});
