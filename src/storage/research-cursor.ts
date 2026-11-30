import { assertJson } from "../domain/schemas.js";
import { canonical, digest } from "./store.js";
import { compile, int, lit, obj, str } from "@earendil-works/pi-schema";

export interface ResearchCursor {
  version: 1; runId: string; watermark: number; queryDigest: string;
  last: { sequence: number; kind: string; id: string; revision: number };
}
const cursorId = () => str({ pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" });
const ordinal = () => int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const validator = compile(obj({ version: lit(1), runId: cursorId(), watermark: ordinal(), queryDigest: str({ pattern: "^[a-f0-9]{64}$" }), last: obj({ sequence: ordinal(), kind: cursorId(), id: cursorId(), revision: ordinal() }) }));
export function encodeResearchCursor(cursor: ResearchCursor) { return Buffer.from(canonical({ ...cursor, checksum: digest(cursor) })).toString("base64url"); }
export function decodeResearchCursor(value: string): ResearchCursor {
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(value)) throw new Error("Invalid research history cursor");
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8")); assertJson(decoded);
    if (!decoded || Array.isArray(decoded) || typeof decoded !== "object") throw new Error("cursor object required");
    const { checksum, ...content } = decoded;
    if (!validator.check(content) || checksum !== digest(content)) throw new Error("cursor mismatch");
    const cursor = content as unknown as ResearchCursor;
    if (cursor.last.sequence > cursor.watermark) throw new Error("cursor watermark mismatch");
    return cursor;
  } catch { throw new Error("Invalid research history cursor"); }
}
