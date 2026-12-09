import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebServer } from "../../src/web/server.js";

async function withServer(run: (base: string, root: string) => Promise<void>, options: { maxBodyBytes?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "mm-web-unit-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), staticRoot: join(process.cwd(), "src/web/public"), maxBodyBytes: options.maxBodyBytes });
  const address = await server.listen();
  try { await run(`http://${address.host}:${address.port}`, join(root, "data")); }
  finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
}

test("web validates paths, request fields, body size, and config before creating a run", async () => {
  await withServer(async (base, root) => {
    const invalidId = await fetch(`${base}/api/runs/not-a-run`);
    assert.equal(invalidId.status, 400);

    const unknown = await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem: {}, unexpected: true }) });
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).error.code, "unknown_field");

    const unknownConfig = await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem: {}, config: { provider: { mode: "mock" }, unknownOption: true } }) });
    assert.equal(unknownConfig.status, 400);

    const unsafeExecution = await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem: {}, config: { provider: { mode: "mock" }, execution: { mode: "bounded" } } }) });
    assert.equal(unsafeExecution.status, 400);
    assert.deepEqual(readdirSync(root), []);
  }, { maxBodyBytes: 1024 });
});

test("web rejects oversized bodies without touching run storage", async () => {
  await withServer(async (base, root) => {
    const response = await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem: "x".repeat(2048) }) });
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error.code, "body_too_large");
    assert.deepEqual(readdirSync(root), []);
  }, { maxBodyBytes: 1024 });
});

test("web health and static entry do not start any runs", async () => {
  await withServer(async (base, root) => {
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).status, "ok");
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /chat\.js/);
    assert.doesNotMatch(html, /app\.js|Problem JSON|研究运行与审计工具|legacy-console|id="create-form"/);
    assert.deepEqual(readdirSync(root), []);
  });
});

test("web refuses a symlink data root", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-web-link-")), target = join(root, "target"), link = join(root, "link");
  try {
    mkdirSync(target);
    symlinkSync(target, link);
    assert.throws(() => createWebServer({ dataRoot: link }), /real directory/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
