import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ArtifactStore, type ArtifactRef } from "../storage/artifacts.js";
import type { ResearchStore } from "../storage/research-store.js";
import { canonical, cleanJson } from "../storage/store.js";

export function putResearchArtifact(store: ResearchStore, value: unknown): ArtifactRef {
  const bytes = Buffer.from(canonical(cleanJson(store.sanitize(value))) + "\n"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const ref = { path: `objects/${sha256}.json`, sha256, bytes: bytes.length };
  if (existsSync(join(store.directory, ref.path))) new ArtifactStore(store.directory).verify(ref);
  else store.writeFile(ref.path, bytes);
  return ref;
}
