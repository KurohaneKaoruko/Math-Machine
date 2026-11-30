import { digest } from "../storage/store.js";
import type { HarnessConfig } from "../runtime/config.js";
import { WORKER_VERSION } from "../tools/worker.js";

export const researchToolVersions = () => ({ math_calculate: WORKER_VERSION, research_read: "1" });
export function researchConfiguration(config: HarnessConfig) { return { config, toolVersions: researchToolVersions(), strategy: "collaborative" }; }
export const researchConfigurationDigest = (config: HarnessConfig) => digest(researchConfiguration(config));
