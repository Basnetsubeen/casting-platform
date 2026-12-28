import { request } from "node:http";
import { z } from "zod";

/** The commands hotel-pair takes, and nothing else. */
export const pairCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), port: z.string().regex(/^port[1-6]$/) }),
  z.strictObject({ action: z.literal("join"), key: z.string().max(80) }),
  z.strictObject({ action: z.literal("switch") }),
  z.strictObject({ action: z.literal("remove"), off: z.boolean().optional() }),
]);
export type PairStatus = { paired: boolean; role?: string; port?: string; problem?: string | null; sessionProblem?: string | null; [key: string]: unknown };

/** hotel-pair runs beside this service, because it has to work while this one is stopped. */
export function askPair(socketPath: string, path: string, sent?: unknown) {
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const data = sent === undefined ? undefined : JSON.stringify(sent);
    const req = request({ socketPath, path, method: data ? "POST" : "GET", agent: false, timeout: data ? 15_000 : 1500, headers: data ? { "content-length": Buffer.byteLength(data) } : {} }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; }).on("error", reject).on("end", () => {
        try { resolve({ status: res.statusCode ?? 502, body: JSON.parse(text) }); } catch (error) { reject(error); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("hotel-pair did not answer"))).on("error", reject).end(data);
  });
}
