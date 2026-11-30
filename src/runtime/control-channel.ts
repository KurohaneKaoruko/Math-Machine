import { existsSync, openSync, closeSync, readFileSync, writeFileSync, fsyncSync, unlinkSync, lstatSync, constants } from "node:fs";
import { join } from "node:path";
import { RunLock } from "../storage/lock.js";
import { RunStore, type Snapshot } from "../storage/store.js";
import { exportRun, exportStatus } from "../storage/exports.js";
import { RunControl, type ControlAction } from "./control.js";
import { clockTransition } from "./clock.js";
import { ResearchStore } from "../storage/research-store.js";
const signalFile = (directory: string) => join(directory, "control.request.json");
export function inspectRun(directory: string): Snapshot & { exportStatus: ReturnType<typeof exportStatus> } { const store = new RunStore(directory, true); try { store.verify(); return { ...store.snapshot(), exportStatus: exportStatus(store) }; } finally { store.close(); } }
export function inspectEvents(directory: string) { const store = new RunStore(directory, true); try { store.verify(); return store.events(); } finally { store.close(); } }
export function requestControl(directory: string, action: ControlAction) {
  if (!["pause", "cancel"].includes(action)) throw new Error("Invalid control action");
  const snapshot = inspectRun(directory);
  if (["completed", "cancelled"].includes(snapshot.lifecycle)) throw new Error("Terminal runs are read-only; create a derived run instead");
  let lock: RunLock;
  try { lock = new RunLock(directory); }
  catch (error) {
    if (!String(error).includes("active writer")) throw error;
    const path = signalFile(directory), fd = openSync(path, "wx", 0o600);
    try { writeFileSync(fd, JSON.stringify({ runId: snapshot.runId, action })); fsyncSync(fd); } finally { closeSync(fd); }
    return { queued: true, runId: snapshot.runId, action };
  }
  const store = new RunStore(directory);
  try {
    if (["completed", "cancelled"].includes(store.snapshot().lifecycle)) throw new Error("Run became terminal before control");
    store.update("inactive_control_applied", { action }, s => { s.lifecycle = action === "pause" ? "paused" : "cancelled"; s.terminationReason = action === "pause" ? "pause_requested" : "cancelled"; });
    clockTransition(store, false); exportRun(store); return { queued: false, runId: snapshot.runId, action };
  } finally { store.close(); lock.release(); }
}
export function watchControlChannel(store: RunStore | ResearchStore, control: RunControl) {
  const poll = () => {
    const path = signalFile(store.directory); if (!existsSync(path)) return;
    try {
      const stat = lstatSync(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2048) throw new Error("Unsafe/oversized control channel");
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      let value; try { value = JSON.parse(readFileSync(fd, "utf8")); } finally { closeSync(fd); }
      const runId = store instanceof ResearchStore ? store.head().runId : store.snapshot().runId;
      if (value.runId !== runId || !["pause", "cancel"].includes(value.action) || Object.keys(value).some(k => !["runId", "action"].includes(k))) throw new Error("Invalid control signal identity/schema");
      unlinkSync(path); control.request(value.action);
    } catch (error) { if (store instanceof ResearchStore) store.transact("control_channel_rejected", { error: String(error) }, () => {}); else store.update("control_channel_rejected", { error: String(error) }, () => {}); clearInterval(timer); }
  };
  const timer = setInterval(poll, 25); poll(); return () => clearInterval(timer);
}
export function installSigint(control: RunControl) {
  const handler = () => control.request("pause"); process.on("SIGINT", handler); return () => process.removeListener("SIGINT", handler);
}
