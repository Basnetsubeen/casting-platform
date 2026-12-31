import { createHash } from "node:crypto";

export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
/** Of a value's JSON, to see whether it changed. */
export const sha256Json = (value: unknown) => sha256(JSON.stringify(value));
