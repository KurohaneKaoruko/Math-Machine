import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { RunControl } from "../../src/runtime/control.js";
import { installSigint } from "../../src/runtime/control-channel.js";
import { runResearchEngine } from "../../src/research/epoch.js";
import { researchEngineFixture } from "./research-engine.js";
import { scriptedResearchDriver } from "./research.js";

const { store } = researchEngineFixture(), control = new RunControl(), removeSigint = installSigint(control);
try {
  await runResearchEngine(store, { control, driverFactory: () => {
    const driver = scriptedResearchDriver([], "sigint-offline-fixture");
    driver.streamFn = () => { process.send?.({ ready: true, directory: store.directory }); return createAssistantMessageEventStream(); }; return driver;
  } });
  store.audit(); process.send?.({ lifecycle: store.head().lifecycle, requests: store.usage("global", store.head().runId).modelRequests });
} finally { removeSigint(); store.close(); process.disconnect?.(); }
