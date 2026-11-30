import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, unlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ArtifactStore, safePath } from "../../src/storage/artifacts.js";
test("content-addressed artifacts reject corrupt, missing, traversing and symlink paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "mm-objects-")), artifacts = new ArtifactStore(dir);
  const ref = artifacts.put({ actual: { roots: ["-1", "1"] } });
  assert.deepEqual(artifacts.verify(ref), { actual: { roots: ["-1", "1"] } });
  assert.deepEqual(artifacts.put({ actual: { roots: ["-1", "1"] } }), ref);
  writeFileSync(join(dir, ref.path), "corrupt"); assert.throws(() => artifacts.verify(ref), /digest/);
  unlinkSync(join(dir, ref.path)); assert.throws(() => artifacts.verify(ref), /ENOENT/);
  for (const path of ["../outside", "/absolute", "objects/../../escape", "objects\\escape"]) assert.throws(() => safePath(dir, path));
  symlinkSync(tmpdir(), join(dir, "escape")); assert.throws(() => safePath(dir, "escape/sensitive"), /symlink/);
});
