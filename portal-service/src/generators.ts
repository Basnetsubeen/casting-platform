import { createHash } from "node:crypto";
import {
  GUEST_SUBNET,
  IFB,
  RESPONDER_PORT,
  STATE_DIR_DEFAULT,
  type AllowEntry,
  type DhcpPool,
  type GuestDns,
  type GuestNet,
  type LineRule,
  type PortRoleEntry,
} from "./types.js";

function ipToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    throw new Error(`Not an IPv4 address: ${ip}`);
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

function parseSubnet(subnet: string): { base: number; bits: number; mask: number } {
  const [ip, bitsText] = subnet.split("/");
  const bits = Number(bitsText);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (ipToInt(ip) & mask) >>> 0, bits, mask };
}

export function inSubnet(ip: string, subnet: string): boolean {
  const { base, mask } = parseSubnet(subnet);
  return (ipToInt(ip) & mask) >>> 0 === base;
}

/** Guest VLANs as entries of their own, in port order, which network-config-service checks when a change is applied. */
export function guestEntries(ports: PortRoleEntry[], dns?: GuestDns, lines: LineRule[] = [], six: string[] = []): PortRoleEntry[] {
  const lineSites = lines.flatMap((l) => (l.sites ? [l.sites] : []));
  return ports
    .flatMap(({ tags, ...port }) => [
      port,
      ...(tags ?? []).filter((t) => t.service === "GUEST").map(({ id, service: _, ...tag }) => ({ ...tag, role: "HOTSPOT", interfaceName: "vlan" + id })),
    ])
    .map((p) => (p.role === "HOTSPOT" ? { ...p, ...(dns && { dns }), ...(lineSites.length && { lineSites }), ...(six.includes(p.interfaceName) && { six: true as const }) } : p));
}
/** These go into dnsmasq's config, so the values network-config-service allowed are checked again here. */
function dhcpExtras({ domain, options, reserved }: DhcpPool, subnet: string) {
  const address = (ip: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && intToIp(ipToInt(ip)) === ip;
  const value: Record<number, (v: string) => boolean> = {
    43: (v) => /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){0,63}$/.test(v),
    ...Object.fromEntries([42, 138, 150].map((c) => [c, (v: string) => v.split(",").every((ip) => address(ip.trim()))])),
    ...Object.fromEntries([66, 67, 160].map((c) => [c, (v: string) => /^[A-Za-z0-9:/._~?&=@+-]{1,200}$/.test(v)])),
  };
  if (
    (domain && !hostname.test(domain)) ||
    options?.some((o) => !value[o.code]?.(o.value)) ||
    reserved?.some((d) => !/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(d.mac) || !address(d.address) || !inSubnet(d.address, subnet))
  )
    throw Error("Invalid guest DHCP settings");
  return { domain, options, reserved };
}

export function guestNetworks(ports: PortRoleEntry[]) {
  const guests = ports.filter((p) => p.role === "HOTSPOT");
  if (!guests.length) throw Error("No HOTSPOT interfaces");
  const wans = ports.filter((p) => p.role === "WAN");
  return guests.map((guest, i) => ({
    ...guestNetFrom([guest, ...wans, ...ports.filter(p => p.role === "CORPORATE")]),
    ...(i ? { ifb: "ifb-" + guest.interfaceName } : {}),
    ...(wans.length > 1 ? { wanIfs: wans.map((w) => w.interfaceName) } : {}),
  }));
}
export function guestNetFrom(
  ports: PortRoleEntry[],
  subnet = ports.find((p) => p.role === "HOTSPOT")?.subnet ?? GUEST_SUBNET,
): GuestNet {
  const guest = ports.find((p) => p.role === "HOTSPOT");
  const wan = ports.find((p) => p.role === "WAN");
  if (!guest) throw new Error("No port has the HOTSPOT role");
  if (!wan) throw new Error("No port has the WAN role");
  const { base, bits } = parseSubnet(subnet);
  const size = 2 ** (32 - bits);
  const { pool, preAuthHttps, preAuthSites, dns, lineSites } = guest;
  if (
    pool &&
    (![pool.start, pool.end].every((ip) => intToIp(ipToInt(ip)) === ip) ||
      ipToInt(pool.start) <= base + 1 ||
      ipToInt(pool.end) >= base + size - 1 ||
      ipToInt(pool.start) > ipToInt(pool.end) ||
      !Number.isInteger(pool.lease) ||
      pool.lease < 60 ||
      pool.lease > 604800)
  )
    throw Error("Invalid guest DHCP scope");
  if (preAuthHttps?.some((ip) => intToIp(ipToInt(ip)) !== ip)) throw Error("Invalid pre-login host");
  if ([...(preAuthSites ?? []), ...(lineSites ?? []).flat(), ...(dns?.names ?? []).map((n) => n.name)].some((name) => !hostname.test(name)))
    throw Error("Invalid website name");
  if ([...(dns?.servers ?? []), ...(dns?.names ?? []).map((n) => n.address)].some((ip) => intToIp(ipToInt(ip)) !== ip))
    throw Error("Invalid DNS address");
  const gatewayIp = guest.gateway ?? intToIp(base + 1), own = ipToInt(gatewayIp);
  if (!inSubnet(gatewayIp, subnet) || own === base || own === base + size - 1 || (own >= (pool ? ipToInt(pool.start) : base + 10) && own <= (pool ? ipToInt(pool.end) : base + size - 6)))
    throw Error("Invalid guest gateway address");
  const staff = ports.find(p => p.role === "CORPORATE");
  const servers = guest.relay;
  if (servers && (guest.dhcp !== false || !staff?.subnet || !/^port[1-6]$/.test(staff.interfaceName) ||
      !Array.isArray(servers) || !servers.length || servers.length > 2 ||
      servers.some(ip => intToIp(ipToInt(ip)) !== ip || !inSubnet(ip, staff.subnet!))))
    throw Error("Invalid guest DHCP relay");
  return {
    guestIf: guest.interfaceName,
    ...(servers && { relay: { servers, via: staff!.interfaceName } }),
    ...(guest.signIn === false ? { open: true as const } : {}),
    ...(guest.six ? { six: true as const } : {}),
    ...(guest.dhcp === false ? { noDhcp: true as const } : {}),
    ...(guest.qos ? { qos: guest.qos } : {}),
    wanIf: wan.interfaceName,
    gatewayIp,
    subnet,
    poolStart: pool?.start ?? intToIp(base + 10),
    poolEnd: pool?.end ?? intToIp(base + size - 6),
    ...(pool ? { lease: pool.lease } : {}),
    ...(pool?.domain || pool?.options || pool?.reserved ? { extras: dhcpExtras(pool, subnet) } : {}),
    ...(preAuthHttps?.length ? { preAuthHttps } : {}),
    ...(preAuthSites?.length ? { preAuthSites } : {}),
    ...(dns ? { dns } : {}),
    ...(lineSites ? { lineSites } : {}),
    portalUrl: `http://${gatewayIp}:5173/?view=portal`,
  };
}

/** Host part of the address, used as the tc class minor (tc reads it as hex). */
export function classMinor(ip: string, subnet: string): number {
  if (!inSubnet(ip, subnet)) throw new Error(`${ip} is outside ${subnet}`);
  const { mask } = parseSubnet(subnet);
  const host = (ipToInt(ip) & ~mask) >>> 0;
  if (host < 2 || host > 0xfffe) throw new Error(`${ip} can't be a guest address`);
  return host;
}

/** These names are written into dnsmasq's config, so nothing but a plain lower-case host name may pass. */
const hostname = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
/** "SITE". Marks a packet to a listed website for the sign-in table, which must not own the learned addresses. */
const SITE_MARK = "0x53495445";
/** The set network-config-service made for a line rule. It works out the same name. */
const nameSet = (names: string[]) => "names_" + createHash("sha256").update([...new Set(names)].sort().join()).digest("hex").slice(0, 10);
const siteSet = (index: number) => (index ? "sites_" + index : "sites");

/**
 * Addresses dnsmasq learned for websites guests may open before signing in. A table of its own,
 * because the sign-in table is replaced whenever a guest comes or goes.
 */
export function sitesRuleset(nets: GuestNet | GuestNet[]): string {
  const listed = [nets].flat().map((net, i) => ({ net, set: siteSet(i) })).filter(({ net }) => net.preAuthSites);
  const reset = "table inet hotelgw_sites {}\ndelete table inet hotelgw_sites;\n";
  if (!listed.length) return reset;
  return [
    reset + "table inet hotelgw_sites {",
    ...listed.map(({ set }) => `  set ${set} { type ipv4_addr; flags timeout; timeout 1d; size 16384; }`),
    "  chain forward {",
    "    type filter hook forward priority -11; policy accept;",
    ...listed.flatMap(({ net, set }) =>
      [...(net.wanIfs ?? [net.wanIf]), "au-relay"].map(
        (wan) =>
          `    iifname "${net.guestIf}" oifname "${wan}" ip saddr ${net.subnet} ip daddr != { 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16 } ip daddr @${set} tcp dport 443 meta mark set ${SITE_MARK}`,
      ),
    ),
    "  }",
    "}",
    "",
  ].join("\n");
}

/** Names a device in the list of those whose speed limit also counts for IPv6. */
export const sixKey = (net: GuestNet, mac: string) => net.guestIf + " " + mac;

function netmask(subnet: string): string {
  return intToIp(parseSubnet(subnet).mask);
}

/**
 * The portal's own table. Separate from network-config-service's `inet hotelgw`, so re-applying
 * the ports config never touches who is signed in. A drop here is final even though hotelgw's
 * forward chain would accept guest → WAN traffic.
 */
export function nftRuleset(input: GuestNet | GuestNet[], allow: AllowEntry[], blocked: string[] = [], shaped: { has(key: string): boolean } = new Set<string>()): string {
  const nets = Array.isArray(input) ? input : [input];
  const lines = [
    "table inet hotelgw_portal {}",
    "delete table inet hotelgw_portal;",
    "",
    "table inet hotelgw_portal {",
  ];
  const forward = ["  chain forward {", "    type filter hook forward priority -10; policy accept;"];
  if (nets.some((n) => n.open)) lines.push("  set blocked {", "    type ether_addr;", ...(blocked.length ? [`    elements = { ${blocked.join(", ")} }`] : []), "  }");
  const redirect = ["  chain prerouting {", "    type nat hook prerouting priority -110;"];
  for (const [index, net] of nets.entries()) {
    const g = `iifname "${net.guestIf}"`;
    if (net.open) {
      // Nobody signs in here, so staff blocks are the only thing that stops a device.
      forward.push(`    ${g} ether saddr @blocked drop`);
      continue;
    }
    const name = index ? "allowed_" + index : "allowed";
    lines.push("  set " + name + " {", "    type ether_addr . ipv4_addr;");
    const entries = allow.filter((e) => inSubnet(e.ip, net.subnet));
    if (entries.length)
      lines.push(`    elements = { ${entries.map((e) => e.mac + " . " + e.ip).join(", ")} }`);
    lines.push("  }");
    const macs = net.six ? [...new Set(entries.map((e) => e.mac))].filter((mac) => shaped.has(sixKey(net, mac))) : [];
    if (net.six) lines.push(`  set six${index ? "_" + index : ""} {`, "    type ether_addr;", ...(macs.length ? [`    elements = { ${macs.join(", ")} }`] : []), "  }");
    for (const wan of [...(net.wanIfs ?? [net.wanIf]), "au-relay"]) {
      const path = `${g} oifname "${wan}"`;
      if (net.preAuthHttps?.length)
        forward.push(
          `    ${path} ip saddr ${net.subnet} ip daddr { ${net.preAuthHttps.join(", ")} } tcp dport 443 accept`,
        );
      if (net.preAuthSites) forward.push(`    ${path} meta mark ${SITE_MARK} accept`);
      // IPv6 addresses come and go, so the device itself is what counts. Turned away at once, it uses IPv4 and finds the sign-in page.
      if (net.six) for (const answer of ["meta l4proto tcp reject with tcp reset", "reject with icmpv6 admin-prohibited"]) forward.push(`    ${path} meta nfproto ipv6 ether saddr != @six${index ? "_" + index : ""} ${answer}`);
      forward.push(`    ${path} ether saddr . ip saddr != @${name} drop`);
    }
    redirect.push(
      `    ${g} tcp dport 80 ether saddr . ip saddr != @${name} dnat ip to ${net.gatewayIp}:${RESPONDER_PORT}`,
    );
  }
  // Installation marker checked before the gateway enables protected guest networks.
  forward.push('    oifname "au-relay" counter comment "aurora-relay-guard"');
  return [...lines, ...forward, "  }", ...redirect, "  }", "}", ""].join("\n");
}

/** `namesDir`: where security-service puts names it locks, such as search with safe search on. Read again on SIGHUP. */
export function dnsmasqConf(input: GuestNet | GuestNet[], stateDir = STATE_DIR_DEFAULT, namesDir?: string): string {
  const nets = Array.isArray(input) ? input : [input];
  const lines = [
    "# Written by portal-service; changes are overwritten.",
    "bind-dynamic",
    "except-interface=lo",
    "domain-needed",
    "bogus-priv",
  ];
  for (const net of nets) {
    const tag = nets.length > 1 ? net.guestIf : null;
    const match = tag ? "tag:" + tag + "," : "";
    lines.push("interface=" + net.guestIf);
    if (net.relay) {
      for (const server of net.relay.servers)
        lines.push("dhcp-relay=" + net.gatewayIp + "," + server + "," + net.relay.via);
      continue;
    }
    if (net.noDhcp) {
      lines.push("no-dhcp-interface=" + net.guestIf);
      continue;
    }
    lines.push(
      `dhcp-range=${tag ? "set:" + tag + "," : ""}${net.poolStart},${net.poolEnd},${netmask(net.subnet)},${net.lease ? net.lease + "s" : "4h"}`,
      `dhcp-option=${match}option:router,${net.gatewayIp}`,
      `dhcp-option=${match}option:dns-server,${net.gatewayIp}`,
      ...(net.open ? [] : [`dhcp-option=${match}114,"${net.portalUrl}"`]),
      ...(net.extras?.domain ? [`dhcp-option=${match}option:domain-name,${net.extras.domain}`] : []),
      ...(net.extras?.options ?? []).map(({ code, value }) =>
        `dhcp-option=${match}${code},` + ([66, 67, 160].includes(code) ? `"${value}"` : value.replaceAll(" ", ""))),
      ...(net.extras?.reserved ?? []).map((d) => `dhcp-host=${d.mac},${d.address}`),
    );
  }
  if (namesDir) lines.push(`hostsdir=${namesDir}/hosts`, `servers-file=${namesDir}/servers`);
  const dns = nets[0].dns;
  if (dns?.servers?.length) lines.push("no-resolv", ...dns.servers.map((ip) => "server=" + ip));
  for (const { name, address } of dns?.names ?? []) lines.push(`host-record=${name},${address}`);
  // Every firewall set that wants the addresses of some names: websites open before sign-in, and line rules.
  const wanted = [...nets.flatMap((n, i) => (n.preAuthSites ? [{ names: n.preAuthSites, set: "hotelgw_sites#" + siteSet(i) }] : [])), ...(nets[0].lineSites ?? []).map((names) => ({ names, set: "hotelgw#" + nameSet(names) }))];
  const sites = [...new Set(wanted.flatMap((w) => w.names))];
  // dnsmasq uses only the closest match for a name, so each line carries every set that covers it.
  for (const site of sites) {
    const sets = new Set(wanted.flatMap(({ names, set }) => (names.some((s) => s === site || site.endsWith("." + s)) ? ["4#inet#" + set] : [])));
    lines.push(`nftset=/${site}/${[...sets].join(",")}`);
  }
  // Answers from its cache don't renew an address in the firewall, so they must be short-lived.
  if (sites.length) lines.push("max-cache-ttl=300");
  return [...lines, `dhcp-leasefile=${stateDir}/dnsmasq.leases`, ""].join("\n");
}

const tc = (...args: string[]) => ["tc", ...args];

/** Rebuilds shaping from scratch. Deletes may fail when nothing exists yet; the caller ignores those. */
export function tcSetupCommands(net: GuestNet): string[][] {
  // Without sign-in devices have no class of their own. They share the network's budget, fairly.
  const shared = net.open && net.qos;
  const root = (dev: string) => [
    tc("qdisc", "del", "dev", dev, "root"),
    tc("qdisc", "add", "dev", dev, "root", "handle", "1:", "htb", "default", shared ? "fffe" : "1"),
    ...(net.qos
      ? [
          tc(
            "class",
            "add",
            "dev",
            dev,
            "parent",
            "1:",
            "classid",
            "1:ffff",
            "htb",
            "rate",
            (dev === net.guestIf ? net.qos.downKbps : net.qos.upKbps) + "kbit",
            "quantum",
            "1514",
          ),
        ]
      : []),
    ...(shared
      ? [
          tc("class", "add", "dev", dev, "parent", "1:ffff", "classid", "1:fffe", "htb", "rate", "1kbit", "ceil", (dev === net.guestIf ? shared.downKbps : shared.upKbps) + "kbit", "quantum", "1514"),
          tc("qdisc", "add", "dev", dev, "parent", "1:fffe", "fq_codel"),
        ]
      : []),
    // Unshaped class for anything without a device class (portal pages, DHCP, the gateway itself).
    // Bound the scheduler turn even at the high unmetered rate.
    tc("class", "add", "dev", dev, "parent", "1:", "classid", "1:1", "htb", "rate", "10gbit", "quantum", "65536"),
  ];
  // Hotel TV (backend :4000 on the appliance) isn't plan-limited. prio 1 beats the device filters (prio 2).
  const hotelTv = tc(
    "filter",
    "add",
    "dev",
    net.guestIf,
    "parent",
    "1:",
    "protocol",
    "ip",
    "prio",
    "1",
    "u32",
    "match",
    "ip",
    "src",
    `${net.gatewayIp}/32`,
    "match",
    "ip",
    "sport",
    "4000",
    "0xffff",
    "flowid",
    "1:1",
  );
  // One lookup by the last part of the guest's address. One filter per guest would be tried in turn for every packet.
  // Not the "flow" classifier: it reads addresses inside tunnels, which a guest chooses.
  const lookup = (dev: string, at: "16" | "12") => [
    tc("filter", "add", "dev", dev, "parent", "1:", "protocol", "ip", "prio", "2", "handle", "2:", "u32", "divisor", "256"),
    tc("filter", "add", "dev", dev, "parent", "1:", "protocol", "ip", "prio", "2", "u32", "match", "u32", "0", "0", "hashkey", "mask", "0x000000ff", "at", at, "link", "2:"),
  ];
  return [
    ["ip", "link", "add", net.ifb ?? IFB, "type", "ifb"],
    ["ip", "link", "set", net.ifb ?? IFB, "up"],
    ...root(net.guestIf),
    hotelTv,
    ...lookup(net.guestIf, "16"),
    tc("qdisc", "del", "dev", net.guestIf, "ingress"),
    tc("qdisc", "add", "dev", net.guestIf, "handle", "ffff:", "ingress"),
    tc(
      "filter",
      "add",
      "dev",
      net.guestIf,
      "parent",
      "ffff:",
      "protocol",
      "ip",
      "u32",
      "match",
      "u32",
      "0",
      "0",
      "action",
      "mirred",
      "egress",
      "redirect",
      "dev",
      net.ifb ?? IFB,
    ),
    ...(net.six ? [tc(..."filter add dev".split(" "), net.guestIf, ..."parent ffff: protocol ipv6 u32 match u32 0 0 action mirred egress redirect dev".split(" "), net.ifb ?? IFB)] : []),
    ...root(net.ifb ?? IFB),
    ...lookup(net.ifb ?? IFB, "12"),
  ];
}

/** Whether a setup command may fail without stopping the setup (it removes or creates what may already be in that state). */
export function isBestEffort(cmd: string[]): boolean {
  return cmd.includes("del") || (cmd[0] === "ip" && cmd[2] === "add");
}

function classArgs(
  net: GuestNet,
  entry: AllowEntry,
  verb: "add" | "change",
  dev: string,
  hex: string,
  kbps: number,
) {
  if (net.qos) {
    const ceiling = Math.min(kbps, dev === net.guestIf ? net.qos.downKbps : net.qos.upKbps);
    // Every authenticated client competes below its own plan ceiling. HTB
    // lends spare capacity to higher priority plans first, in each direction.
    return tc(
      "class",
      verb,
      "dev",
      dev,
      "parent",
      "1:ffff",
      "classid",
      "1:" + hex,
      "htb",
      "rate",
      "1kbit",
      "ceil",
      ceiling + "kbit",
      "prio",
      entry.downKbps >= net.qos.priorityKbps ? "0" : "4",
      "quantum",
      "1514",
    );
  }
  return tc(
    "class",
    verb,
    "dev",
    dev,
    "parent",
    "1:",
    "classid",
    `1:${hex}`,
    "htb",
    "rate",
    `${kbps}kbit`,
    "ceil",
    `${kbps}kbit`,
  );
}

/** A device's place in the lookup table: the bucket is the last part of its address, the entry the part before. */
function slot(minor: number) {
  const bucket = (minor & 255).toString(16);
  return { bucket: `2:${bucket}:`, handle: `2:${bucket}:${((minor >> 8) + 1).toString(16)}` };
}

export function tcAddDevice(net: GuestNet, e: AllowEntry): string[][] {
  const minor = classMinor(e.ip, net.subnet);
  const hex = minor.toString(16);
  const { bucket, handle } = slot(minor);
  const side = (dev: string, kbps: number, dir: "dst" | "src") => [
    classArgs(net, e, "add", dev, hex, kbps),
    tc("qdisc", "add", "dev", dev, "parent", `1:${hex}`, "fq_codel"),
    tc(
      "filter",
      "add",
      "dev",
      dev,
      "parent",
      "1:",
      "protocol",
      "ip",
      "prio",
      "2",
      "handle",
      handle,
      "u32",
      "ht",
      bucket,
      "match",
      "ip",
      dir,
      `${e.ip}/32`,
      "flowid",
      `1:${hex}`,
    ),
  ];
  return [...side(net.guestIf, e.downKbps, "dst"), ...side(net.ifb ?? IFB, e.upKbps, "src")];
}

/** Puts a device's IPv6 in the class its IPv4 address has. Its IPv6 addresses change, its hardware address doesn't. */
export const tcSixAdd = (net: GuestNet, mac: string, minor: number) =>
  ([[net.guestIf, "dst_mac"], [net.ifb ?? IFB, "src_mac"]] as const).map(([dev, side]) => tc("filter", "add", "dev", dev, "parent", "1:", "protocol", "ipv6", "prio", "3", "handle", "0x" + minor.toString(16), "flower", side, mac, "flowid", "1:" + minor.toString(16)));
export const tcSixDel = (net: GuestNet, minor: number) =>
  [net.guestIf, net.ifb ?? IFB].map((dev) => tc("filter", "del", "dev", dev, "parent", "1:", "protocol", "ipv6", "prio", "3", "handle", "0x" + minor.toString(16), "flower"));

export function tcChangeDevice(net: GuestNet, e: AllowEntry): string[][] {
  const hex = classMinor(e.ip, net.subnet).toString(16);
  return [
    classArgs(net, e, "change", net.guestIf, hex, e.downKbps),
    classArgs(net, e, "change", net.ifb ?? IFB, hex, e.upKbps),
  ];
}

export function tcDelDevice(net: GuestNet, ip: string): string[][] {
  const minor = classMinor(ip, net.subnet);
  const hex = minor.toString(16);
  return [net.guestIf, net.ifb ?? IFB].flatMap((dev) => [
    tc("filter", "del", "dev", dev, "parent", "1:", "protocol", "ip", "prio", "2", "handle", slot(minor).handle, "u32"),
    tc("class", "del", "dev", dev, "classid", `1:${hex}`),
  ]);
}
