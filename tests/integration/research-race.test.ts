import assert from "node:assert/strict";
import test from "node:test";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { ResearchStore } from "../../src/storage/research-store.js";

const file = new URL("../fixtures/research-race.js", import.meta.url);
function spawn(args: string[] = []) {
  const child = fork(file, args, { stdio: ["ignore", "pipe", "pipe", "ipc"] }); let stderr = ""; child.stderr!.on("data", chunk => { stderr += chunk; });
  const messages: any[] = [], waiters: { match: (message: any) => boolean; resolve: (message: any) => void; reject: (error: Error) => void }[] = [];
  child.on("message", message => { const index = waiters.findIndex(waiter => waiter.match(message)); if (index < 0) messages.push(message); else waiters.splice(index, 1)[0]!.resolve(message); });
  child.on("exit", code => { if (code) waiters.splice(0).forEach(waiter => waiter.reject(new Error(`${code}: ${stderr}`))); });
  return { child, wait(match: (message: any) => boolean) { const index = messages.findIndex(match); if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0]); return new Promise<any>((resolve, reject) => waiters.push({ match, resolve, reject })); } };
}
async function close(child: ChildProcess) { const done = once(child, "exit"); child.send({ command: "close" }); await done; }
for (const first of ["control", "completion"]) test(`two processes arbitrate ${first}-first control/completion by committed order without new dispatch or terminal revival`, { timeout: 10000 }, async () => {
  const writer = spawn();
  try {
    const ready = await writer.wait(message => message.ready);
    if (first === "completion") { writer.child.send({ command: "finalize" }); const result = await writer.wait(message => message.finalized); assert.equal(result.head.lifecycle, "completed"); }
    const client = spawn(["control", ready.directory, "pause"]); const result = await client.wait(() => true); await once(client.child, "exit");
    assert.equal(result.queued, first === "control"); if (first === "control") await writer.wait(message => message.controlled);
    writer.child.send({ command: "late-gate" }); const late = await writer.wait(message => message.lateGate); assert.equal(late.committed, false); assert.equal(late.unchanged, true);
    writer.child.send({ command: "finalize" }); const final = await writer.wait(message => message.finalized);
    assert.equal(final.head.lifecycle, first === "control" ? "pausing" : "completed"); assert.equal(final.requests, ready.requests);
    if (first === "control") assert.equal(final.complete, false); else assert.equal(final.head.mathematicalOutcome, "established");
    const reader = new ResearchStore(ready.directory, { readOnly: true }); try { reader.audit(); } finally { reader.close(); }
    await close(writer.child);
  } finally { if (writer.child.exitCode === null && writer.child.signalCode === null) writer.child.kill("SIGKILL"); }
});
test("a second-process control prevents new authorization; duplicate grants are idempotent before and after control", { timeout: 10000 }, async () => {
  const writer = spawn();
  try {
    const ready = await writer.wait(message => message.ready); writer.child.send({ command: "pause" }); await writer.wait(message => message.paused);
    const grant = { schemaVersion: 1, grantId: "race-grant", runId: ready.runId, expectedVersion: 0, activeTimeLimitMs: null };
    writer.child.send({ command: "grant", grant }); const first = await writer.wait(message => message.granted); assert.equal(first.head.authorizationVersion, 1);
    const client = spawn(["control", ready.directory, "cancel"]); await client.wait(() => true); await once(client.child, "exit"); await writer.wait(message => message.controlled && message.lifecycle === "cancelling");
    writer.child.send({ command: "grant", grant }); const repeated = await writer.wait(message => message.granted); assert.equal(repeated.head.authorizationVersion, 1); assert.equal(repeated.duplicate, true);
    writer.child.send({ command: "grant", grant: { ...grant, grantId: "not-authorized-after-cancel", expectedVersion: 1 } }); const rejected = await writer.wait(message => message.rejected); assert.match(rejected.rejected, /inactive resumable/); assert.equal(rejected.head.authorizationVersion, 1);
    writer.child.send({ command: "finalize" }); const completion = await writer.wait(message => message.finalized); assert.equal(completion.complete, false); assert.equal(completion.head.lifecycle, "cancelling"); assert.equal(completion.requests, ready.requests);
    await close(writer.child);
  } finally { if (writer.child.exitCode === null && writer.child.signalCode === null) writer.child.kill("SIGKILL"); }
});
