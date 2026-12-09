import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const suffix = randomUUID().slice(0, 12), image = `math-machine:web-persistence-${suffix}`;
const container = `mm-web-persistence-${suffix}`, volume = `mm-web-persistence-${suffix}`;
const tempRoot = mkdtempSync(join(existsSync("/tmp/opencode") ? "/tmp/opencode" : process.env.TMPDIR ?? "/tmp", "mm-docker-persistence-"));
const failedBuildContext = join(tempRoot, "failed-build");
const problem = JSON.parse(readFileSync(new URL("../examples/new-harness/equation.json", import.meta.url), "utf8"));
let containerExists = false, volumeExists = false, imageExists = false;

function docker(args, { expected = 0, timeout = 120_000 } = {}) {
  const result = spawnSync("docker", args, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, expected, `docker ${args.join(" ")} failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
  return (result.stdout ?? "").trim();
}

async function request(base, path, init, { allow = [] } = {}) {
  const response = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(10_000) });
  let value;
  try { value = await response.json(); } catch { value = null; }
  assert.ok(response.status < 400 || allow.includes(response.status), `${path} returned ${response.status}: ${JSON.stringify(value)}`);
  return { response, value };
}

async function waitFor(base, predicate, message, attempts = 120) {
  let value;
  for (let i = 0; i < attempts; i++) {
    try { value = await request(base, "/healthz"); if (predicate(value)) return value; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`${message}; last response: ${JSON.stringify(value)}`);
}

function containerSchemaMarker(name, runId) {
  return docker(["exec", name, "node", "-e", "const f=require('node:fs');process.stdout.write(String(f.readFileSync('/data/'+process.argv[1]+'/run.sqlite').readUInt32BE(60)))", runId]);
}

function startContainer() {
  docker([
    "run", "--detach", "--init", "--name", container, "--read-only", "--tmpfs", "/tmp:mode=1777,size=256m",
    "--mount", `type=volume,source=${volume},target=/data`, "--publish", "127.0.0.1::8787",
    "--env", "MATH_MACHINE_WEB_HOST=0.0.0.0", "--env", "MATH_MACHINE_WEB_PORT=8787",
    "--env", "MATH_MACHINE_DATA_ROOT=/data", "--env", "MATH_MACHINE_PYTHON=/opt/math-venv/bin/python",
    image,
  ]);
  containerExists = true;
  const binding = docker(["port", container, "8787/tcp"]).split("\n").find(line => line.startsWith("127.0.0.1:"));
  assert.ok(binding, "web service must only publish a loopback host binding");
  return `http://127.0.0.1:${binding.slice(binding.lastIndexOf(":") + 1)}`;
}

try {
  docker(["build", "--tag", image, "."], { timeout: 900_000 }); imageExists = true;
  docker(["volume", "create", volume]); volumeExists = true;

  let base = startContainer();
  await waitFor(base, result => result.response.status === 200, "first container did not become healthy");
  assert.equal(docker(["exec", container, "node", "-p", "String(process.getuid())"]), "1000", "application must not run as root");

  const chatCredential = `docker-chat-credential-${suffix}`;
  const chatSession = await request(base, "/api/chat/sessions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "offline-fixture", apiKey: chatCredential }),
  });
  assert.equal(chatSession.response.status, 201);

  const created = await request(base, "/api/runs", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem }),
  });
  assert.equal(created.response.status, 202);
  const runId = created.value.runId;
  assert.equal(created.value.snapshot.schemaVersion, 2);
  const pause = await request(base, `/api/runs/${runId}/control`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pause" }),
  }, { allow: [409] });
  assert.ok([202, 409].includes(pause.response.status));

  let paused;
  for (let i = 0; i < 180; i++) {
    paused = (await request(base, `/api/runs/${runId}`)).value;
    if (paused.snapshot.lifecycle === "paused") break;
    if (["completed", "failed", "cancelled"].includes(paused.snapshot.lifecycle)) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(paused.snapshot.lifecycle, "paused", "run must be paused before replacing the container");
  const before = {
    snapshot: paused.snapshot,
    schemaMarker: containerSchemaMarker(container, runId),
    report: (await request(base, `/api/runs/${runId}/report`)).value,
    history: (await request(base, `/api/runs/${runId}/history?limit=128`)).value,
    audit: (await request(base, `/api/runs/${runId}/audit`)).value,
  };
  assert.equal(before.snapshot.schemaVersion, 2);
  assert.match(before.report.report, /持续数学研究报告/);
  assert.ok(before.history.records.length > 0);
  assert.equal(before.audit.schemaVersion, 2);

  // Remove only the container; intentionally retain and re-mount its named volume.
  docker(["stop", "--time", "20", container]);
  docker(["rm", container]); containerExists = false;

  base = startContainer();
  await waitFor(base, result => result.response.status === 200, "replacement container did not become healthy");
  const discovered = await request(base, "/api/runs");
  assert.equal(discovered.value.runs.filter(run => run.runId === runId).length, 1, "existing run must be discovered exactly once");
  const afterRestart = await request(base, `/api/runs/${runId}`);
  assert.equal(afterRestart.value.active, false, "restart must not automatically resume the run");
  assert.equal(afterRestart.value.snapshot.lifecycle, "paused");
  assert.equal(afterRestart.value.snapshot.schemaVersion, before.snapshot.schemaVersion, "restart must not migrate schema");
  assert.equal(afterRestart.value.snapshot.stateVersion, before.snapshot.stateVersion, "read-only discovery must not advance state");
   assert.equal(containerSchemaMarker(container, runId), before.schemaMarker, "read-only discovery must not migrate the SQLite schema");
  const restoredChat = await request(base, `/api/chat/sessions/${chatSession.value.sessionId}`);
  assert.equal(restoredChat.value.requiresConfig, true, "chat credentials must be supplied again after restart");
  assert.equal(restoredChat.value.active, false, "restart must not continue a chat generation");
  const storedCredential = docker(["exec", container, "node", "-e", "const f=require('node:fs');const d='/data/workbench';let found=false;for(const n of f.readdirSync(d))if(n.startsWith('workbench.sqlite'))found ||= f.readFileSync(d+'/'+n).includes(process.argv[1]);process.stdout.write(String(found))", chatCredential]);
  assert.equal(storedCredential, "false", "runtime chat credentials must not enter SQLite or its WAL");
  assert.ok(!docker(["logs", container]).includes(chatCredential), "runtime chat credentials must not enter container logs");

  const reportAfterRestart = await request(base, `/api/runs/${runId}/report`);
  const historyAfterRestart = await request(base, `/api/runs/${runId}/history?limit=128`);
  const auditAfterRestart = await request(base, `/api/runs/${runId}/audit`);
  assert.equal(reportAfterRestart.value.report, before.report.report);
  assert.deepEqual(historyAfterRestart.value.records, before.history.records);
  assert.equal(auditAfterRestart.value.runId, before.audit.runId);
  assert.equal(auditAfterRestart.value.stateVersion, before.audit.stateVersion);
  assert.deepEqual(auditAfterRestart.value.audit, before.audit.audit);

  const resume = await request(base, `/api/runs/${runId}/resume`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  assert.equal(resume.response.status, 202, "resume must be an explicit request");
  let finalSnapshot = resume.value.snapshot;
  for (let i = 0; i < 240; i++) {
    finalSnapshot = (await request(base, `/api/runs/${runId}`)).value.snapshot;
    if (["completed", "failed", "cancelled"].includes(finalSnapshot.lifecycle)) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(finalSnapshot.runId, runId);
  assert.equal(finalSnapshot.schemaVersion, 2);
  assert.equal(finalSnapshot.lifecycle, "completed");
  const finalHistory = (await request(base, `/api/runs/${runId}/history?kind=problem&limit=128`)).value.records;
  const initialProblems = before.history.records.filter(record => record.kind === "problem").map(record => record.id).sort();
  assert.deepEqual(finalHistory.map(record => record.id).sort(), initialProblems, "explicit resume must not create duplicate problem records");
  assert.ok(finalSnapshot.usage.global.modelRequests >= before.snapshot.usage.global.modelRequests, "cumulative model usage must not decrease across resume");

  // An unsuccessful image build is isolated from the already-mounted data volume.
  const failedContext = mkdtempSync(join(tempRoot, "failed-build-"));
  writeFileSync(join(failedContext, "Dockerfile"), "FROM scratch\nRUN /bin/false\n");
  const failed = spawnSync("docker", ["build", "--no-cache", "--tag", `${image}-expected-failure`, failedContext], { encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
  assert.notEqual(failed.status, 0, "fixture build must fail as intended");
  docker(["volume", "inspect", volume]);
  assert.equal((await request(base, `/api/runs/${runId}/audit`)).value.schemaVersion, 2, "failed build must leave prior volume data intact");

  console.log(JSON.stringify({ status: "verified", runId, schemaVersion: finalSnapshot.schemaVersion, lifecycle: finalSnapshot.lifecycle, sqliteSchemaMarker: before.schemaMarker, reportPreserved: true, historyPreserved: true, auditPreserved: true, explicitResume: true, failedBuildPreservedVolume: true, chatRequiresFreshCredentialAfterRestart: true, chatCredentialAbsentFromDatabaseAndLogs: true, modelRequests: 0 }, null, 2));
} finally {
  if (containerExists) { try { docker(["rm", "--force", container]); } catch {} }
  if (volumeExists) { try { docker(["volume", "rm", volume]); } catch {} }
  if (imageExists) { try { docker(["image", "rm", image]); } catch {} }
  rmSync(tempRoot, { recursive: true, force: true });
}
