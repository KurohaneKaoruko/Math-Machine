import { mkdir, writeFile } from "node:fs/promises";
import { exportSchemas } from "../dist/src/domain/schemas.js";
import { FormalCertificateSchema } from "../dist/src/verification/formal.js";
import { HarnessConfigSchema } from "../dist/src/runtime/config.js";

await mkdir(new URL("../schemas/", import.meta.url), { recursive: true });
for (const [name, schema] of Object.entries({ ...exportSchemas(), FormalCertificate: FormalCertificateSchema, HarnessConfig: HarnessConfigSchema })) {
  await writeFile(new URL(`../schemas/${name}.schema.json`, import.meta.url), JSON.stringify(schema, null, 2) + "\n");
}
