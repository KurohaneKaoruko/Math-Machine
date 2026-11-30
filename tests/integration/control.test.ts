import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { RunControl } from "../../src/runtime/control.js";
import { equation } from "../fixtures/problems.js";
test("pause and cancel abort an active real Pi request and prevent any subsequent task scheduling", { timeout: 5000 }, async () => {
  for (const action of ["pause", "cancel"] as const) {
    const control = new RunControl(); let propagated = false;
    const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-control-")), problem: equation, control, driverFactory: (task, context) => {
      const base = demoDriverFactory(task, context);
      return { ...base, streamFn: (_model, _context, options) => {
        options?.signal?.addEventListener("abort", () => { propagated = true; }, { once: true });
        queueMicrotask(() => control.request(action)); return createAssistantMessageEventStream();
      } };
    } });
    assert.equal(state.lifecycle, action === "pause" ? "paused" : "cancelled", state.error); assert.equal(propagated, true);
    assert.equal(state.tasks.length, 1); assert.equal(state.attempts.length, 1); assert.equal(state.attempts[0].executionStatus, "cancelled");
    assert.equal(state.clock.runningSince, null);
  }
});
