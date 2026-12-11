import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectWorkspace } from "../../src/research/project-workspace.js";

test("project workspace lists, reads and writes only inside the selected tree with compare-before-write", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-project-workspace-"));
  try {
    mkdirSync(join(root, "src")); mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "src", "index.js"), "export const answer = 42;\n");
    writeFileSync(join(root, ".env"), "secret=do-not-list");
    writeFileSync(join(root, ".npmrc"), "//registry.example/:_authToken=secret");
    const workspace = new ProjectWorkspace(root), listing = workspace.listDirectories(".");
    assert.deepEqual(listing.directories, ["src"]);
    assert.equal(workspace.listFiles(".").entries.some(item => item.name === ".env"), false);
    assert.equal(workspace.listFiles(".").entries.some(item => item.name === ".npmrc"), false);
    const source = workspace.readFile("src", "index.js");
    assert.equal(source.content, "export const answer = 42;\n");
    const changed = workspace.writeFile("src", "index.js", "export const answer = 43;\n", source.sha256);
    assert.equal(changed.status, "succeeded"); assert.equal(readFileSync(join(root, "src", "index.js"), "utf8"), "export const answer = 43;\n");
    assert.throws(() => workspace.writeFile("src", "index.js", "clobber", source.sha256), /文件已变化/);
    assert.throws(() => workspace.writeFile("src", "new.js", "new", "a".repeat(64)), /文件已不存在/);
    assert.throws(() => workspace.readFile(".", "../outside"), /路径无效/);
    assert.throws(() => workspace.readFile(".", ".env"), /受保护/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("workspace validation parses code without executing it", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-project-validate-"));
  try {
    writeFileSync(join(root, "ok.mjs"), "globalThis.__workspaceSideEffect = true;\nexport const x = 1;\n");
    writeFileSync(join(root, "bad.js"), "const = ;\n");
    writeFileSync(join(root, "notes.txt"), "plain text\n");
    writeFileSync(join(root, "notes.md"), "# Draft\n\n```python\nprint('unfinished')\n");
    writeFileSync(join(root, "paper.tex"), "\\begin{proof}\nA statement.\n\\end{proof}\n");
    writeFileSync(join(root, "bad-paper.tex"), "\\begin{align}\na=b\n\\end{proof}\n");
    const workspace = new ProjectWorkspace(root), controller = new AbortController();
    const valid = await workspace.validateFile(".", "ok.mjs", controller.signal);
    assert.equal(valid.status, "succeeded");
    const invalid = await workspace.validateFile(".", "bad.js", controller.signal);
    assert.equal(invalid.status, "failed");
    assert.equal((await workspace.validateFile(".", "notes.md", controller.signal)).status, "failed");
    assert.equal((await workspace.validateFile(".", "paper.tex", controller.signal)).status, "succeeded");
    assert.equal((await workspace.validateFile(".", "bad-paper.tex", controller.signal)).status, "failed");
    assert.equal((globalThis as any).__workspaceSideEffect, undefined);
    await assert.rejects(workspace.validateFile(".", "notes.txt", controller.signal), /仅支持/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
