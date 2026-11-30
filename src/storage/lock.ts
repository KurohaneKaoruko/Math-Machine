import { openSync, closeSync, writeFileSync, fsyncSync, readFileSync, unlinkSync, lstatSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";

export class RunLock {
  private readonly token = randomUUID();
  readonly path: string;
  constructor(directory: string) {
    const directoryStat = lstatSync(directory); if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error("Unsafe writer directory");
    this.path = join(directory, "writer.lock");
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.path, "wx", 0o600);
        try { writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), owner: this.token })); fsyncSync(fd); } finally { closeSync(fd); }
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (lstatSync(this.path).isSymbolicLink()) throw new Error("Unsafe writer lock symlink");
        const raw = readFileSync(this.path, "utf8");
        let lock: any;
        try { lock = JSON.parse(raw); } catch { throw new Error("Unverifiable writer lock; inspect manually"); }
        if (lock.host !== hostname() || !Number.isSafeInteger(lock.pid) || lock.pid <= 0 || typeof lock.owner !== "string") throw new Error("Unverifiable writer lock owner");
        try { process.kill(lock.pid, 0); throw new Error("Run is locked by an active writer"); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
        const guardPath = join(directory, "writer.reclaim");
        let guard: number;
        try { guard = openSync(guardPath, "wx", 0o600); }
        catch { throw new Error("Concurrent or interrupted lock reclamation; inspect writer.reclaim"); }
        try {
          if (readFileSync(this.path, "utf8") !== raw) throw new Error("Writer lock changed during stale-owner check");
          unlinkSync(this.path);
        } finally { closeSync(guard); unlinkSync(guardPath); }
      }
    }
    throw new Error("Writer lock contention");
  }
  release() {
    if (lstatSync(this.path).isSymbolicLink()) throw new Error("Writer lock was replaced");
    const lock = JSON.parse(readFileSync(this.path, "utf8"));
    if (lock.owner !== this.token || lock.pid !== process.pid) throw new Error("Cannot release another writer's lock");
    unlinkSync(this.path);
  }
}
