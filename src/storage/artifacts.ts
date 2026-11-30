import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, readFileSync, realpathSync, lstatSync, existsSync, unlinkSync } from "node:fs";
import { resolve, relative, join, dirname, isAbsolute } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { canonical } from "./store.js";
import { redactor } from "./redaction.js";

export interface ArtifactRef { path: string; sha256: string; bytes: number }
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function safePath(root: string, rel: string): string {
  if (!rel || isAbsolute(rel) || rel.includes("\\") || rel.split("/").some(p => !p || p === ".." || p === ".")) throw new Error("Unsafe artifact relative path");
  const absolute = resolve(root, rel), base = realpathSync(root);
  if (relative(base, absolute).startsWith("..") || isAbsolute(relative(base, absolute))) throw new Error("Artifact path escapes run directory");
  let current = base;
  for (const part of rel.split("/")) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error("Artifact symlink is forbidden");
  }
  return absolute;
}

export function atomicWrite(root: string, rel: string, bytes: string | Buffer) {
  const target = safePath(root, rel);
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temp = `${target}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  try {
    renameSync(temp, target);
    const parent = openSync(dirname(target), "r");
    try { fsyncSync(parent); } finally { closeSync(parent); }
  } catch (error) { if (existsSync(temp)) unlinkSync(temp); throw error; }
}

export class ArtifactStore {
  constructor(readonly root: string, readonly sanitize: (v: any) => any = redactor()) {}
  put(value: unknown): ArtifactRef {
    const bytes = Buffer.from(canonical(this.sanitize(value)) + "\n");
    const hash = sha(bytes), path = `objects/${hash}.json`;
    const target = safePath(this.root, path);
    if (existsSync(target)) this.verify({ path, sha256: hash, bytes: bytes.length });
    else atomicWrite(this.root, path, bytes);
    return { path, sha256: hash, bytes: bytes.length };
  }
  verify(ref: ArtifactRef) {
    const bytes = readFileSync(safePath(this.root, ref.path));
    if (sha(bytes) !== ref.sha256 || bytes.length !== ref.bytes) throw new Error(`Artifact digest mismatch: ${ref.path}`);
    return JSON.parse(bytes.toString("utf8"));
  }
  verifyAll(refs: ArtifactRef[]) { for (const ref of refs) this.verify(ref); }
}
