import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import type { CommandRunner } from "./apply.js";
import { ipsecName, networks, type PortsConfig } from "./types.js";

/** Keys live apart from the plan, which is shown, compared and kept in the history. */
export const TUNNEL_KEYS = "/etc/network-config-service/tunnel-keys.json";
/** Read by strongSwan through /etc/swanctl/conf.d/hotel.conf. */
export const TUNNEL_CONF = "/etc/network-config-service/ipsec.conf";

const text = (path: string) => fs.readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
async function write(path: string, data: string) {
  await fs.writeFile(path + ".tmp", data, { mode: 0o600, flush: true });
  await fs.rename(path + ".tmp", path);
}
export const TunnelKeys = async (path = TUNNEL_KEYS): Promise<Record<string, string>> => JSON.parse((await text(path)) ?? "{}");

/** Every key gets an id of its own and is never replaced, so undoing a change brings the old key back too. */
export async function saveTunnelKey(typed?: string, path = TUNNEL_KEYS): Promise<{ key: string; secret?: string }> {
  const secret = typed ?? randomBytes(32).toString("base64url"), key = randomBytes(16).toString("hex");
  // shortcut: replaced keys stay in this root-only file. Clear them out if hotels change keys often.
  await write(path, JSON.stringify({ ...(await TunnelKeys(path)), [key]: secret }));
  return typed ? { key } : { key, secret };
}

// Strongest first. The last ones are for older firewalls. Nothing below 2048-bit groups or SHA-256.
const IKE = "aes256gcm16-prfsha384-ecp384, aes256gcm16-prfsha256-ecp256, aes256-sha256-ecp256, aes256-sha256-modp2048, aes128-sha256-modp2048";
const ESP = "aes256gcm16-ecp384, aes256gcm16-ecp256, aes256-sha256-ecp256, aes256-sha256-modp2048, aes256gcm16, aes256-sha256, aes128-sha256";

/** Settings for strongSwan. Null when there are no links. */
export function swanctl(config: PortsConfig, keys: Record<string, string>): string | null {
  if (!config.tunnels?.length) return null;
  const inside = networks(config);
  const links = config.tunnels.map((t) => {
    if (!keys[t.key]) throw new Error(`The key for ${t.name} is missing. Enter it again.`);
    const waits = !t.remote;
    return `  link-${t.id} {
    version = 2
    remote_addrs = ${t.remote ?? "%any"}
    proposals = ${IKE}
    dpd_delay = 30s
    keyingtries = 0
    rekey_time = 8h
    if_id_in = ${1000 + t.id}
    if_id_out = ${1000 + t.id}
    local {
      auth = psk${t.ourId ? "\n      id = " + t.ourId : ""}
    }
    remote {
      auth = psk${t.theirId ?? t.remote ? "\n      id = " + (t.theirId ?? t.remote) : ""}
    }
    children {
      net {
        local_ts = ${t.access.map((id) => inside.find((n) => n.id === id)!.subnet).join(", ")}
        remote_ts = ${t.networks.join(", ")}
        esp_proposals = ${ESP}
        rekey_time = 1h
        start_action = ${waits ? "none" : "start"}
        close_action = ${waits ? "none" : "start"}
        dpd_action = ${waits ? "clear" : "restart"}
      }
    }
  }`;
  });
  const secrets = config.tunnels.map((t) => `  ike-${t.id} {\n    id = ${t.theirId ?? t.remote}\n    secret = 0s${Buffer.from(keys[t.key]).toString("base64")}\n  }`);
  return `connections {\n${links.join("\n")}\n}\nsecrets {\n${secrets.join("\n")}\n}\n`;
}

/** True when the settings changed. */
export async function writeTunnels(config: PortsConfig, conf = TUNNEL_CONF, keys = TUNNEL_KEYS): Promise<boolean> {
  const want = swanctl(config, config.tunnels?.length ? await TunnelKeys(keys) : {});
  if ((await text(conf)) === want) return false;
  if (want === null) await fs.unlink(conf);
  else await write(conf, want);
  return true;
}

export type TunnelState = { id: number; up: boolean; seconds: number | null; rx: number; tx: number; reason: "key" | "settings" | "networks" | "silent" | null };
const WHY: [RegExp, TunnelState["reason"]][] = [
  [/AUTHENTICATION_FAILED|AUTH_FAILED|no shared key found|MAC mismatched/i, "key"], [/NO_PROPOSAL_CHOSEN|no acceptable proposal/i, "settings"],
  [/TS_UNACCEPTABLE|traffic selectors .* unacceptable/i, "networks"], [/giving up after \d+ retransmits|unable to resolve/i, "silent"],
];
/** `swanctl --list-sas --raw` and the newest log lines. The log says why a link won't come up. */
export function parseTunnels(ids: number[], sas: string, log: string): TunnelState[] {
  return ids.map((id) => {
    const sa = sas.split("\n").find((l) => l.includes(`{link-${id} {`) && /state=ESTABLISHED/.test(l) && /state=INSTALLED/.test(l));
    const sum = (field: string) => [...(sa ?? "").matchAll(new RegExp(`\\b${field}=(\\d+)`, "g"))].reduce((n, m) => n + Number(m[1]), 0);
    const last = sa ? undefined : log.split("\n").filter((l) => l.includes(`<link-${id}|`)).flatMap((l) => WHY.filter(([r]) => r.test(l)).map(([, why]) => why)).at(-1);
    return { id, up: !!sa, seconds: sa ? Number(/\bestablished=(\d+)/.exec(sa)?.[1] ?? 0) : null, rx: sum("bytes-in"), tx: sum("bytes-out"), reason: last ?? null };
  });
}
export async function tunnels(runner: CommandRunner, config: PortsConfig): Promise<TunnelState[] | null> {
  const ids = (config.tunnels ?? []).map((t) => t.id);
  if (!ids.length) return [];
  try {
    const [sas, log] = await Promise.all([runner.run("swanctl", ["--list-sas", "--raw"]), runner.run("journalctl", ["-u", "strongswan", "-n", "400", "-o", "cat", "--no-pager"]).catch(() => ({ stdout: "" }))]);
    return parseTunnels(ids, sas.stdout, log.stdout);
  } catch { return null; }
}
export const tunnelLinks = (c: PortsConfig) => (c.tunnels ?? []).map((t) => ipsecName(t.id));
