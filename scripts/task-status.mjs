import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
const state = JSON.parse(execFileSync("openspec", ["instructions", "apply", "--change", "rebuild-pi-math-agent-harness", "--json"], { encoding: "utf8", env: { ...process.env, OPENSPEC_TELEMETRY: "0" } }));
const task = state.tasks.find(t => !t.done);
if (task && readFileSync(task.sourcePath, "utf8").split("\n")[task.line - 1] !== "- [ ] " + task.description) throw new Error("Task location drifted");
console.log(JSON.stringify({ state: state.state, progress: state.progress, next: task }, null, 2));
