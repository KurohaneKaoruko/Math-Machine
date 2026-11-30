import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { RunLock } from "../../src/storage/lock.js";
import { RunStore } from "../../src/storage/store.js";

test("an actual second process cannot steal a live lock and can read a committed snapshot", () => {
  const dir = mkdtempSync(join(tmpdir(), "mm-lock-"));
  const lock = new RunLock(dir), store = new RunStore(dir);
  store.initialize({ runId: "lock-test" });
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import {RunLock} from ${JSON.stringify(new URL("../../src/storage/lock.js", import.meta.url).href)};
    import {RunStore} from ${JSON.stringify(new URL("../../src/storage/store.js", import.meta.url).href)};
    try { new RunLock(${JSON.stringify(dir)}); process.exit(2); } catch(e) { if (!/active writer/.test(e.message)) throw e; }
    const ro = new RunStore(${JSON.stringify(dir)},true); if(ro.snapshot().runId!=="lock-test") process.exit(3); ro.close();
  `], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  store.close(); lock.release();
  const exited = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  writeFileSync(join(dir, "writer.lock"), JSON.stringify({ pid: exited.pid, host: hostname(), owner: "old-owner" }));
  const recovered = new RunLock(dir); recovered.release();
});
