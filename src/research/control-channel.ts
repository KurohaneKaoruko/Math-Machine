import { closeSync, constants, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ResearchStore } from "../storage/research-store.js";
import { RunLock } from "../storage/lock.js";
import { finishResearchControl, requestResearchControl } from "./lifecycle.js";
import { exportResearch } from "./exports.js";

/** 活动运行只通知现有写者；不通过第二个连接写状态或绕过提交次序。 */
export async function requestResearchControlAtDirectory(directory: string, action: "pause" | "cancel") {
  if (!["pause", "cancel"].includes(action)) throw new Error("Invalid research control action");
  const inspect = new ResearchStore(directory, { readOnly: true }); let head;
  try { head = inspect.head(); } finally { inspect.close(); }
  if (["completed", "cancelled", "failed"].includes(head.lifecycle)) return { queued: false, terminal: true, runId: head.runId, action };
  let lock: RunLock;
  try { lock = new RunLock(directory); }
  catch (error) {
    if (!String(error).includes("active writer")) throw error;
    const path = join(directory, "control.request.json"), value = { runId: head.runId, action }; let fd: number;
    try { fd = openSync(path, "wx", 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const stat = lstatSync(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2048) throw new Error("Unsafe pending research control");
      const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); let pending;
      try { pending = JSON.parse(readFileSync(file, "utf8")); } finally { closeSync(file); }
      if (pending.runId !== head.runId || pending.action !== action) throw new Error("A different research control request is pending");
      return { queued: true, runId: head.runId, action };
    }
    try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
    return { queued: true, runId: head.runId, action };
  }
  let store: ResearchStore | undefined;
  try { store = new ResearchStore(directory); requestResearchControl(store, action); finishResearchControl(store); await exportResearch(store); return { queued: false, runId: head.runId, action, lifecycle: store.head().lifecycle }; }
  finally { store?.close(); lock.release(); }
}
