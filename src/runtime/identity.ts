import { createRequire } from "node:module";

export const HARNESS_VERSION = "0.1.0";
export const PI_VERSION = "1.7.0";
export const SCHEMA_VERSION = 1;

/** 检查真实安装包，不以配置中的自报版本替代运行身份。 */
export function runtimeIdentity() {
  if (Number(process.versions.node.split(".")[0]) < 24) {
    throw new Error("Math Machine requires Node.js >=24");
  }
  const require = createRequire(import.meta.url);
  const pi = require("@earendil-works/pi-agent-core/package.json") as { version: string };
  if (pi.version !== PI_VERSION) {
    throw new Error(`Unsupported Pi version: expected ${PI_VERSION}, found ${pi.version}`);
  }
  return {
    harness: HARNESS_VERSION,
    schemaVersion: SCHEMA_VERSION,
    node: process.versions.node,
    platform: process.platform,
    agentRuntime: "@earendil-works/pi-agent-core",
    piVersion: pi.version,
  } as const;
}
