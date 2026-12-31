import { allowedTimers } from "./adaptive-bfd.js";
import { z } from "zod";
import { promises as fs } from "node:fs";
import type { CommandRunner } from "./apply.js";
import { routingPreview, bfdProfile } from "./routing-preview.js";
import { networks, type PortsConfig } from "./types.js";

import { paths, linksFor, programs, multiFields, uses, transitPeers } from "./transit.js";
import { ensureVpnKey } from "./vpn.js";

const keyFile = "/etc/network-config-service/routing.key";
let pending: Promise<string> | undefined;
export function routingKey() {
  return (pending ??= ensureVpnKey(keyFile, true).finally(() => {
    pending = undefined;
  }));
}
const base = {
  ...multiFields,
  peers: transitPeers,
  link: z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/),
  forwardFrom: z.array(z.string().max(10)).max(32).optional(),
  peer: z.ipv4(),
  imports: z.array(z.cidrv4()).min(1).max(64),
};
export const routing = z.discriminatedUnion("protocol", [
  z.strictObject({
    ...base,
    protocol: z.literal("bgp"),
    local: z.number().int(),
    remote: z.number().int(),
    exports: z.array(base.link).max(32),
  }),
  z.strictObject({ ...base, protocol: z.literal("ospf"), area: z.ipv4() }),
  z.strictObject({ ...base, protocol: z.literal("rip") }),
  z.strictObject({ ...base, protocol: z.literal("eigrp"), local: z.number().int().min(1).max(65535) }),
]);
export type Routing = z.infer<typeof routing>;
export function compile(c: PortsConfig) {
  const p = routing.parse(c.dynamic);
  const { forwardFrom, ...profile } = p;
  if (forwardFrom?.some((id) => !networks(c).some((n) => n.id === id && n.role === "LAN" && !n.off && id !== p.link)))
    throw Error("Only private LANs can opt in to routed policies.");
  const preview = routingPreview(c, profile);
  if (!preview.candidate) throw Error(preview.error);
  const files = preview.files ?? [{ protocol: p.protocol, config: preview.candidate }];
  const zebra =
    programs(p)
      .flatMap((row, i) => {
        const suffix = i ? "_" + row.protocol.toUpperCase() : "";
        const prefix = "PERMITTED" + suffix,
          map = "ACCEPTED" + suffix;
        return [
          ...row.imports.map((n) => "ip prefix-list " + prefix + " permit " + n),
          "ip prefix-list " + prefix + " deny 0.0.0.0/0 le 32",
          "route-map " + map + " permit 10",
          " match ip address prefix-list " + prefix,
          "exit",
          "route-map " + map + " deny 20",
          "exit",
          "ip protocol " + row.protocol + " route-map " + map,
        ];
      })
      .join("\n") + "\n";
  return { zebra, daemon: p.protocol + "d", config: preview.candidate, files };
}

const unit = (d: string) => "aurora-route@" + d + ".service";
const dir = "/run/aurora-routing";
export async function stopRouting(r: CommandRunner) {
  await r.run("systemctl", ["stop", ...["bgpd", "ospfd", "ripd", "eigrpd", "bfdd", "zebra"].map(unit)]);
  const { stdout } = await r.run("ip", ["-j", "-d", "link", "show", "type", "wireguard"]);
  for (const device of JSON.parse(stdout || "[]"))
    if (/^aur-r[1-8]$/.test(device.ifname) && device.ifalias === "aurora-routing")
      await r.run("ip", ["link", "del", device.ifname]);
}
export async function startRouting(c: PortsConfig, r: CommandRunner) {
  const { files, zebra } = compile(c);
  // Dedicated units. Never take over a pre-existing router.
  if (
    await r.run("systemctl", ["is-active", "--quiet", "frr.service"]).then(
      () => true,
      () => false,
    )
  )
    throw Error("Another FRR service is active");
  await r.run("install", ["-d", "-o", "frr", "-g", "frrvty", "-m", "775", "/run/frr"]);
  await fs.mkdir(dir, { recursive: true, mode: 0o755 });
  const profile = c.dynamic!;
  if (profile.peers) {
    const identity = await routingKey();
    for (const [index, { key, link, local, peer, port }] of paths(profile).entries()) {
      if (!key || key.publicKey === identity) throw Error("Use a different remote routing key.");
      await r.run("ip", ["link", "add", link, "type", "wireguard"]);
      await r.run("ip", ["link", "set", link, "alias", "aurora-routing"]);
      await r.run("wg", [
        "set",
        link,
        "private-key",
        keyFile,
        "listen-port",
        String(port),
        "peer",
        key.publicKey,
        "endpoint",
        key.endpoint + ":" + port,
        "allowed-ips",
        [
          peer + "/32",
          ...programs(profile)
            .filter((row) => uses(row, index))
            .flatMap((row) => row.imports),
          "224.0.0.0/4",
        ].join(","),
        "persistent-keepalive",
        "10",
      ]);
      await r.run("ip", ["addr", "add", local + "/30", "dev", link]);
      await r.run("ip", ["link", "set", link, "mtu", "1400", "multicast", "on", "up"]);
    }
  }
  for (const [name, text] of [
    ["zebra", zebra],
    ...(profile.bfd ? [["bfdd", bfdProfile(profile)]] : []),
    ...files.map((f) => [f.protocol + "d", f.config]),
  ]) {
    const file = dir + "/" + name + ".conf";
    await fs.writeFile(file + ".new", text, { mode: 0o644 });
    await fs.rename(file + ".new", file);
    await r.run("vtysh", ["-C", "-f", file]);
    await r.run("systemctl", ["start", unit(name)]);
    // The daemon may ignore unknown commands even on a successful start.
    let ready = false;
    const required = text
      .split("\n")
      .map((s) => s.trim())
      .filter((line) =>
        /^(ip ospf bfd|profile AURORA|transmit-interval |receive-interval |neighbor .* bfd profile |timers basic |ip ospf (hello|dead)-interval |neighbor .* timers |ip protocol |router |redistribute |route-map PASS_|match ip address prefix-list PASS_|ip prefix-list PASS_.* permit )/.test(
          line,
        ),
      );
    for (let attempt = 0; attempt < 20; attempt++) {
      const output = await r.run("vtysh", ["-d", name, "-c", "show running-config"]).catch(() => null);
      const active = new Set(output?.stdout.split("\n").map((s) => s.trim().replace(/ seq [0-9]+ /, " ")));
      if (output && required.every((line) => active.has(line))) {
        ready = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!ready) throw Error(name + " configuration not active");
  }
}

export async function routingReady(p: Routing, r: CommandRunner) {
  return (await inspectRouting(p, r)).ready;
}

export async function inspectRouting(p: Routing, r: CommandRunner) {
  const sessions = p.peers ? (await r.run("wg", ["show", "all", "latest-handshakes"])).stdout.trim().split("\n") : [];
  const bfd: unknown = p.bfd
    ? await r
        .run("vtysh", ["-d", "bfdd", "-c", "show bfd peers json"])
        .then((out) => JSON.parse(out.stdout))
        .catch(() => null)
    : null;
  const reports = await Promise.all(programs(p).map((row) => inspectProtocol(row, r, sessions, bfd)));
  return {
    ready: reports.every((row) => row.ready),
    peers: p.peers ? reports.flatMap((row) => row.peers ?? []) : undefined,
  };
}
async function inspectProtocol(p: Routing, r: CommandRunner, sessions: string[], bfd: unknown) {
  const { stdout } = await r.run("ip", ["-j", "-4", "route", "show", "exact", p.imports[0]]);
  const protocols = { bgp: 186, ospf: 188, rip: 189, eigrp: 192 };
  const routes = JSON.parse(stdout);
  const links = linksFor(p);
  const active = (n: (typeof links)[number]): boolean =>
    Array.isArray(routes) &&
    routes.some(
      (route) =>
        (route.protocol === p.protocol || Number(route.protocol) === protocols[p.protocol]) &&
        (route.nexthops ?? [route]).some(
          (h: { dev: string; gateway: string; flags?: string[] }) =>
            h.dev === n.link && h.gateway === n.peer && !h.flags?.some((f) => f === "linkdown" || f === "dead"),
        ),
    );
  if (!p.peers) return { ready: active(links[0]) };

  const bgp =
    p.protocol === "bgp"
      ? JSON.parse((await r.run("vtysh", ["-d", "bgpd", "-c", "show bgp ipv4 unicast summary json"])).stdout).peers
      : null;
  // Debian FRR 8.4 provides consistent text tables for these three daemons.
  // Require an actual adjacency (or recent RIPv2 update), even on the standby.
  const command = {
    ospf: "show ip ospf neighbor",
    rip: "show ip rip status",
    eigrp: "show ip eigrp neighbors",
    bgp: "",
  }[p.protocol];
  const rows = command
    ? (await r.run("vtysh", ["-d", p.protocol + "d", "-c", command])).stdout
        .split("\n")
        .map((line) => line.trim().split(/\s+/))
    : [];
  const peers = links.map((n) => {
    const authenticated = sessions.some((row) => {
      const [link, key, stamp] = row.split(/\s+/);
      const age = Date.now() / 1000 - Number(stamp);
      return link === n.link && key === n.key?.publicKey && age >= 0 && age < 180;
    });
    const established =
      p.protocol === "bgp"
        ? bgp?.[n.peer]?.state === "Established" && Number(bgp[n.peer].pfxRcd) > 0
        : rows.some((cols) => {
            if (p.protocol === "ospf")
              return cols[2]?.startsWith("Full/") && cols.includes(n.peer) && cols.includes(n.link + ":" + n.local);
            if (p.protocol === "eigrp") return cols[1] === n.peer && cols[2] === n.link && Number(cols[3]) > 0;
            if (cols[0] !== n.peer || !/^00:0[01]:[0-5][0-9]$/.test(cols[4])) return false;
            return Number(cols[4].slice(3, 5)) * 60 + Number(cols[4].slice(6)) < (p.fast ? 20 : 90);
          });
    const check = p.bfd && (p.protocol === "bgp" || p.protocol === "ospf");
    const entries = Array.isArray(bfd)
      ? bfd.filter((item) => item?.peer === n.peer && !item.multihop && item.interface === n.link)
      : [];
    const status =
      entries.length !== 1
        ? ("unknown" as const)
        : entries.every((item) => item.status === "up")
          ? ("up" as const)
          : ("down" as const);
    // RFC 5880 §6.8.4. Detection and forwarding convergence are different.
    const session = entries[0];
    const timers = [
      "receive-interval",
      "remote-transmit-interval",
      "remote-detect-multiplier",
      "transmit-interval",
      "remote-receive-interval",
      "detect-multiplier",
    ].map((k) => session?.[k]);
    const valid =
      status === "up" && timers.every((v, i) => Number.isInteger(v) && v > 0 && v <= (i % 3 === 2 ? 255 : 3600000));
    const detectMs = valid ? Math.max(timers[0], timers[1]) * timers[2] : undefined;
    // A rapid trial with a slow or unverified peer must not be committed.
    const mismatch =
      p.bfdIntervalMs === 100 &&
      status === "up" &&
      (!valid ||
        !allowedTimers(timers[0], timers[3], timers[5]) ||
        !allowedTimers(timers[1], timers[4], timers[2]) ||
        (!p.bfdAdaptive && (timers[0] !== 100 || timers[1] !== 100)));
    return {
      protocol: p.protocol,
      endpoint: n.key!.endpoint,
      active: active(n),
      authenticated,
      established,
      ...(check
        ? { bfd: status, ...(detectMs ? { bfdDetectMs: detectMs } : {}), ...(mismatch ? { bfdMismatch: true } : {}) }
        : {}),
    };
  });
  return {
    peers,
    ready:
      peers.some((n) => n.active) &&
      peers.every(
        (n) => n.authenticated && n.established !== false && (!n.bfd || (n.bfd === "up" && !n.bfdMismatch)),
      ),
  };
}
