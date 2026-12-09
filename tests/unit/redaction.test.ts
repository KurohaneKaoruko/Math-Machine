import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunStore } from "../../src/storage/store.js";
import { ArtifactStore, atomicWrite } from "../../src/storage/artifacts.js";
import { redactor, streamingRedactor } from "../../src/storage/redaction.js";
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

test("redaction preserves governance versions, pricing rates and relative artifact paths", () => {
  const sanitize = redactor([], { PATH: "/bin", HOME: "/home/private" });
  const value = { authorizationVersion: 3, authorizationDigest: "a".repeat(64), credentialConfigured: false, pricing: { reasoning: 2 }, hidden: { reasoning: "private chain" }, path: "objects/fixture.json", verificationMethod: "formal", authorization: "Bearer private-token", api_key: "private-key", HOME: "/home/private" };
  const clean = sanitize(value);
  assert.equal(clean.authorizationVersion, 3); assert.equal(clean.authorizationDigest, value.authorizationDigest);
  assert.equal(clean.pricing.reasoning, 2); assert.equal(clean.hidden.reasoning, "[REDACTED]");
  assert.equal(clean.credentialConfigured, false); assert.equal(clean.path, value.path);
  assert.doesNotMatch(JSON.stringify(clean), /private-token|private-key|\/home\/private/);
});

test("streaming redaction hides credentials split at every delta boundary and still emits incremental text", () => {
  const secret = "fixture streaming credential", env = { PRIVATE_TOKEN: "private-token-value" };
  const input = `${"公开文字 ".repeat(90)}${secret} Bearer abcdefghijkl api_key = hidden-value /root/private/file ${env.PRIVATE_TOKEN} ${"安全结尾 ".repeat(90)}`;
  for (const chunkSize of [1, 7, 256, input.length]) {
    const stream = streamingRedactor([secret], env);
    let output = "";
    for (let offset = 0; offset < input.length; offset += chunkSize) output += stream.push(input.slice(offset, offset + chunkSize));
    assert.ok(output.length > 0, "long responses must stream before finish");
    output += stream.finish();
    assert.doesNotMatch(output, /fixture streaming credential|abcdefghijkl|hidden-value|\/root\/private\/file|private-token-value/);
    assert.match(output, /公开文字/);
  }
});
