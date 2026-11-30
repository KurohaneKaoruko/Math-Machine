import { solve, demoDriverFactory } from "../../dist/src/api/index.js";
import { RunControl } from "../../dist/src/runtime/control.js";
import { installSigint } from "../../dist/src/runtime/control-channel.js";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { readFileSync } from "node:fs";
const control = new RunControl(), uninstall = installSigint(control);
try {
  const result = await solve({ directory: process.argv[2], problem: JSON.parse(readFileSync(new URL("../../examples/new-harness/equation.json", import.meta.url), "utf8")), control, driverFactory: (task, context) => ({ ...demoDriverFactory(task, context), streamFn: () => { process.send?.("ready"); return createAssistantMessageEventStream(); } }) });
  process.send?.({ lifecycle: result.lifecycle, attempts: result.attempts.length });
} finally { uninstall(); }
