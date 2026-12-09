import { mkdir, writeFile } from "node:fs/promises";
import { exportSchemas } from "../dist/src/domain/schemas.js";
import { FormalCertificateSchema } from "../dist/src/verification/formal.js";
import { HarnessConfigSchema } from "../dist/src/runtime/config.js";
import { researchSchemas, ResearchExecutionSchema, PublicReferenceSchema, ResearchUsageSchema } from "../dist/src/domain/research.js";
import { WorkbenchSchemas } from "../dist/src/research/workbench-schemas.js";

await mkdir(new URL("../schemas/", import.meta.url), { recursive: true });
const continuous = Object.fromEntries(Object.entries({ ...researchSchemas, ResearchExecution: ResearchExecutionSchema, PublicReference: PublicReferenceSchema, ResearchUsage: ResearchUsageSchema }).map(([name, schema]) => [name, { $schema: "https://json-schema.org/draft/2020-12/schema", $id: `urn:math-machine:${name}:v${["ResearchHead", "ResearchSnapshot"].includes(name) ? 2 : 1}`, ...structuredClone(schema) }]));
for (const [name, schema] of Object.entries({ ...exportSchemas(), ...continuous, ...WorkbenchSchemas, FormalCertificate: FormalCertificateSchema, HarnessConfig: HarnessConfigSchema })) {
  await writeFile(new URL(`../schemas/${name}.schema.json`, import.meta.url), JSON.stringify(schema, null, 2) + "\n");
}
