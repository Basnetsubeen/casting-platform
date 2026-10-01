import { Prisma } from "@prisma/client";

/**
 * Prisma's Json? columns distinguish SQL NULL from the JSON value `null` and
 * reject a plain `null` in an update — `Prisma.JsonNull` is the required
 * sentinel for "clear this JSON column". Use this to adapt a Zod-validated
 * `T | null | undefined` field (where `null` means "the client asked to
 * clear it") into a value Prisma's generated update types accept.
 */
export function jsonOrNull<T>(value: T | null | undefined): T | undefined | Prisma.JsonNullValueInput {
  return value === null ? Prisma.JsonNull : value;
}
