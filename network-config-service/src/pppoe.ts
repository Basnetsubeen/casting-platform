import { chmod, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "./apply.js";
import { keep, kept } from "./kept.js";
import type { PortConfig, PortsConfig } from "./types.js";

/** One root-only file for each line, read by hotel-pppoe@.service. */
export const PEERS = "/etc/ppp/peers";
const unit = (n: string) => `hotel-pppoe@${n}.service`;
const quoted = (v: string) => '"' + v.replace(/[\\"]/g, "\\$&") + '"';

export function peerFile(p: PortConfig, password: string, six = false) {
  const { user, vlan, service } = p.pppoe!, n = p.portId.slice(4);
  return [
    "plugin pppoe.so", "nic-" + (vlan ? "line" + n : p.portId), ...(service ? ["pppoe-service " + quoted(service)] : []),
    "ifname " + p.interfaceName, "user " + quoted(user), "password " + quoted(password), "hide-password",
    // networkd adds the route, so the line check alone decides which line is used.
    "noauth", "noipdefault", "nodefaultroute", six ? "+ipv6" : "noipv6", "noaccomp", "nopcomp", "noccp", "mtu 1492", "mru 1492",
    // A line that went quiet is dialled again after 30 seconds, for ever.
    "lcp-echo-interval 10", "lcp-echo-failure 3", "persist", "maxfail 0", "holdoff 5", "",
  ].join("\n");
}

/** Starts, restarts or stops each line to match the plan. */
export async function dial(config: PortsConfig, passwords: Record<string, string>, runner: CommandRunner, dir = PEERS) {
  const lines = config.ports.filter((p) => p.pppoe), old = (await readdir(dir).catch(() => [])).filter((f) => /^hotel-[1-6]$/.test(f));
  for (const p of lines) if (!passwords[p.pppoe!.key]) throw new Error(`The PPPoE password for ${p.name || "port " + p.portId.slice(4)} is missing. Enter it again.`);
  for (const f of old.filter((v) => !lines.some((p) => v === "hotel-" + p.portId.slice(4)))) {
    await runner.run("systemctl", ["stop", unit(f.slice(6))]);
    await unlink(join(dir, f));
    await unlink(join(dir, f + ".old")).catch(() => {});
  }
  if (lines.length) await mkdir(dir, { recursive: true });
  for (const p of lines) {
    const n = p.portId.slice(4), path = join(dir, "hotel-" + n), want = peerFile(p, passwords[p.pppoe!.key], config.ipv6?.wan === p.portId);
    const same = (await kept(path, (text) => text)) === want;
    if (!same) { await keep(path, want); await chmod(path, 0o600); }
    await runner.run("systemctl", [same ? "start" : "restart", unit(n)]);
  }
}

export type Trouble = "password" | "silent" | null;
/** The newest log lines of one line. Null once it has an address. */
export function why(log: string): Trouble {
  let found: Trouble = null;
  for (const l of log.split("\n"))
    if (/local +IP address/.test(l)) found = null;
    else if (/authentication failed|failed to authenticate/i.test(l)) found = "password";
    else if (/waiting for PAD[OS]|Unable to complete PPPoE/i.test(l)) found = "silent";
  return found;
}
export const trouble = (runner: CommandRunner, n: string): Promise<Trouble> =>
  runner.run("journalctl", ["-u", unit(n), "-n", "60", "-o", "cat", "--no-pager"]).then((r) => why(r.stdout), () => null);
