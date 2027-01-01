import { setOf } from "./apps.js";
import { FILE_TYPES, startsOf } from "./files.js";
import { homeOf, mayOpen, type Network } from "./networks.js";
import type { Policy } from "./policy.js";

/** Rule numbers: even ones report a program, odd ones stop a file whose fingerprint is blocked. */
export const PROGRAM_SID = 8_800_000;
/** One downloaded program, known by its fingerprint. The file itself is never kept. */
export interface Program {
  sha256: string; name: string; size: number; at: number; last: number; count: number;
  network: string; device: { ip: string; mac: string | null }; host: string | null;
  decision: { what: "ok" | "block"; by: string; at: number } | null;
  /** Staff were told that a list names it. */
  told?: true;
}

/** The engine refuses an empty table, and this matches no file. */
const NOTHING = "0".repeat(64);
const table = (blocked: string[]) => setOf("programs", blocked) + ".sha256";
const chosen = (policy: Policy, networks: Network[]) => networks.filter((n) => mayOpen(n) && policy.programs.includes(n.id));

export const programFiles = (policy: Policy, networks: Network[], blocked: string[]): Record<string, string> =>
  chosen(policy, networks).length ? { [table(blocked)]: [NOTHING, ...blocked].join("\n") + "\n" } : {};

/** Engine rules that take the fingerprint of every program a hotel device downloads. They match when its last part arrives, so a blocked file is never complete. */
export function programRules(policy: Policy, networks: Network[], blocked: string[]): string {
  const lines: string[] = [], types = FILE_TYPES.filter((t) => t.id === "programs" || t.id === "scripts");
  for (const net of chosen(policy, networks)) for (const proto of ["http", "http2", "ftp-data"]) {
    const rule = (action: string, name: string, odd: number, match: string) => lines.push(`${action} ${proto} any any -> ${homeOf(net)} any (msg:"${name}"; flow:established,to_client; ${match} sid:${PROGRAM_SID + lines.length * 2 + odd}; rev:1;)`);
    if (blocked.length) rule("drop", "Blocked program", 1, `filesha256:${table(blocked)};`);
    for (const match of types.flatMap((t) => startsOf(t, proto))) rule("alert", "Program", 0, `${match} filesha256:!${table(blocked)};`);
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}
