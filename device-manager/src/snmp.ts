import snmp from "net-snmp";

/** What one session with a switch or access point can do. Only equipment.ts and socket-power.ts change anything. */
export interface Snmp {
  /** One value each, or null where the device has none. */
  get(oids: string[]): Promise<unknown[]>;
  /** Everything under one OID, by the rest of its number. */
  walk(oid: string, max?: number): Promise<Map<string, unknown>>;
  /** Changes one number, or one list of sockets. */
  set(oid: string, value: number | Buffer): Promise<void>;
  close(): void;
}
export type SnmpTarget = { address: string; port?: number } & (
  | { version: "2c"; community: string }
  | { version: "3"; user: string; auth: "sha" | "sha256" | "sha512"; authKey: string; priv: "aes" | "aes256b" | "aes256r"; privKey: string });
/** It answered, but did not accept the sign-in. */
export class SnmpRefused extends Error {}

// Only a device that is there can say no. Silence and an unreachable address are not a refusal.
const failed = (error: Error) => (error.name === "RequestTimedOutError" || "code" in error && typeof error.code === "string" ? error : new SnmpRefused(error.message));

export function openSnmp(to: SnmpTarget, { timeout = 3000, retries = 1 } = {}): Snmp {
  const options = { port: to.port ?? 161, timeout, retries, transport: "udp4", idBitsSize: 32 } as const;
  const session = to.version === "2c" ? snmp.createSession(to.address, to.community, { ...options, version: snmp.Version2c })
    : snmp.createV3Session(to.address, { name: to.user, level: snmp.SecurityLevel.authPriv, authProtocol: snmp.AuthProtocols[to.auth], authKey: to.authKey, privProtocol: snmp.PrivProtocols[to.priv], privKey: to.privKey } as never, { ...options, version: snmp.Version3 } as never);
  let broken: Error | undefined;
  session.on("error", (error: Error) => { broken = error; });
  return {
    get: (oids) => new Promise((resolve, reject) => {
      if (broken) return reject(broken);
      session.get(oids, (error: Error | null, found?: { value?: unknown }[]) => (error ? reject(failed(error)) : resolve((found ?? []).map((v) => (snmp.isVarbindError(v as never) ? null : v.value ?? null)))));
    }),
    walk: (oid, max = 5000) => new Promise((resolve, reject) => {
      if (broken) return reject(broken);
      const found = new Map<string, unknown>();
      session.subtree(oid, 25, (rows: { oid: string; value?: unknown }[]) => {
        for (const row of rows) if (!snmp.isVarbindError(row as never)) found.set(row.oid.slice(oid.length + 1), row.value);
        return found.size >= max;
      }, (error?: Error | null) => (error ? reject(failed(error)) : resolve(found)));
    }),
    set: (oid, value) => new Promise((resolve, reject) => {
      if (broken) return reject(broken);
      session.set([{ oid, type: typeof value === "number" ? snmp.ObjectType.Integer : snmp.ObjectType.OctetString, value }] as never, (error: Error | null, done?: unknown[]) => {
        const bad = error ?? (done ?? []).filter((v) => snmp.isVarbindError(v as never)).map(() => new Error("refused"))[0];
        return bad ? reject(failed(bad)) : resolve();
      });
    }),
    close: () => session.close(),
  };
}
