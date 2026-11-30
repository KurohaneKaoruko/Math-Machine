import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/storage/store.js";
import { ArtifactStore, atomicWrite } from "../../src/storage/artifacts.js";
import { redactor } from "../../src/storage/redaction.js";
test("canary secrets and private thinking never enter SQLite, artifacts or exports", () => {
  const secret = "canary-credential-ABCDEFG", sanitize = redactor([secret], {});
  const dir = mkdtempSync(join(tmpdir(), "mm-redact-"));
  const store = new RunStore(dir, false, sanitize), artifacts = new ArtifactStore(dir, sanitize);
  const data = { parameters: { value: secret }, stdout: `answer ${secret}`, error: `${secret}${"x".repeat(9000)}`, content: [{ type: "thinking", thinking: "private-canary" }, { type: "text", text: secret }], authorization: `Bearer ${secret}` };
  store.initialize(data); store.update("sensitive", data, s => { s.last = data; });
  const ref = artifacts.put(data);
  atomicWrite(dir, "report.md", JSON.stringify(sanitize(data)));
  store.verify(); store.close();
  for (const name of [...readdirSync(dir).filter(n => n !== "objects"), ref.path]) {
    const bytes = readFileSync(join(dir, name)).toString("utf8");
    assert.ok(!bytes.includes(secret), name); assert.ok(!bytes.includes("private-canary"), name);
  }
  assert.ok(sanitize(data).error.length < 4200);
});
