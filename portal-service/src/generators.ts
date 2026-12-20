import { GUEST_SUBNET, IFB, RESPONDER_PORT, STATE_DIR_DEFAULT, type AllowEntry, type GuestNet, type PortRoleEntry } from "./types.js";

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
  return ((ipToInt(ip) & mask) >>> 0) === base;
}

export function guestNetFrom(ports: PortRoleEntry[], subnet = ports.find(p=>p.role==="HOTSPOT")?.subnet ?? GUEST_SUBNET): GuestNet {
  const guest = ports.find((p) => p.role === "HOTSPOT");
  const wan = ports.find((p) => p.role === "WAN");
  if (!guest) throw new Error("No port has the HOTSPOT role");
  if (!wan) throw new Error("No port has the WAN role");
  const { base, bits } = parseSubnet(subnet);
  const size = 2 ** (32 - bits);
  const {pool,preAuthHttps}=guest;
  if (pool && (![pool.start,pool.end].every(ip=>intToIp(ipToInt(ip))===ip) ||
    ipToInt(pool.start)<=base+1 || ipToInt(pool.end)>=base+size-1 || ipToInt(pool.start)>ipToInt(pool.end) ||
    !Number.isInteger(pool.lease) || pool.lease<60 || pool.lease>604800)) throw Error("Invalid guest DHCP scope");
  if(preAuthHttps?.some(ip=>intToIp(ipToInt(ip))!==ip)) throw Error("Invalid pre-login host");
  const gatewayIp = intToIp(base + 1);
  return {
    guestIf: guest.interfaceName,
    wanIf: wan.interfaceName,
    gatewayIp,
    subnet,
    poolStart: pool?.start ?? intToIp(base + 10),
    poolEnd: pool?.end ?? intToIp(base + size - 6),
    ...(pool ? {lease:pool.lease} : {}),
    ...(preAuthHttps?.length ? {preAuthHttps} : {}),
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

function netmask(subnet: string): string {
  return intToIp(parseSubnet(subnet).mask);
}

/**
 * The portal's own table. Separate from network-config-service's `inet hotelgw`, so re-applying
 * the ports config never touches who is signed in. A drop here is final even though hotelgw's
 * forward chain would accept guest → WAN traffic.
 */
export function nftRuleset(net: GuestNet, allow: AllowEntry[]): string {
  const g = `iifname "${net.guestIf}"`;
  const lines = [
    "table inet hotelgw_portal {}",
    "delete table inet hotelgw_portal;",
    "",
    "table inet hotelgw_portal {",
    "  set allowed {",
    "    type ether_addr . ipv4_addr;",
  ];
  if (allow.length) lines.push(`    elements = { ${allow.map((e) => `${e.mac} . ${e.ip}`).join(", ")} }`);
  lines.push(
    "  }",
    "",
    "  chain forward {",
    "    type filter hook forward priority -10; policy accept;",
    ...(net.preAuthHttps?.length ? [`    ${g} oifname "${net.wanIf}" ip saddr ${net.subnet} ip daddr { ${net.preAuthHttps.join(", ")} } tcp dport 443 accept`] : []),
    `    ${g} oifname "${net.wanIf}" ether saddr . ip saddr != @allowed drop`,
    "  }",
    "",
    "  chain prerouting {",
    // Before Docker's DNAT (priority -100); port 80 isn't published by any container.
    "    type nat hook prerouting priority -110;",
    `    ${g} tcp dport 80 ether saddr . ip saddr != @allowed dnat ip to ${net.gatewayIp}:${RESPONDER_PORT}`,
    "  }",
    "}",
    "",
  );
  return lines.join("\n");
}

export function dnsmasqConf(net: GuestNet, stateDir = STATE_DIR_DEFAULT): string {
  return [
    "# Written by portal-service; changes are overwritten.",
    `interface=${net.guestIf}`,
    // Binds only the guest port's address, and keeps working if the link comes up after dnsmasq.
    "bind-dynamic",
    "except-interface=lo",
    "domain-needed",
    "bogus-priv",
    `dhcp-range=${net.poolStart},${net.poolEnd},${netmask(net.subnet)},${net.lease ? net.lease+"s" : "4h"}`,
    `dhcp-option=option:router,${net.gatewayIp}`,
    `dhcp-option=option:dns-server,${net.gatewayIp}`,
    // RFC 8910: tells modern phones where the portal is without waiting for a probe.
    `dhcp-option=114,"${net.portalUrl}"`,
    `dhcp-leasefile=${stateDir}/dnsmasq.leases`,
    "",
  ].join("\n");
}

const tc = (...args: string[]) => ["tc", ...args];

/** Rebuilds shaping from scratch. Deletes may fail when nothing exists yet; the caller ignores those. */
export function tcSetupCommands(net: GuestNet): string[][] {
  const root = (dev: string) => [
    tc("qdisc", "del", "dev", dev, "root"),
    tc("qdisc", "add", "dev", dev, "root", "handle", "1:", "htb", "default", "1"),
    // Unshaped class for anything without a device class (portal pages, DHCP, the gateway itself).
    tc("class", "add", "dev", dev, "parent", "1:", "classid", "1:1", "htb", "rate", "10gbit"),
  ];
  // Hotel TV (backend :4000 on the appliance) isn't plan-limited. prio 1 beats device filters (prio = host part >= 2).
  const hotelTv = tc(
    "filter", "add", "dev", net.guestIf, "parent", "1:", "protocol", "ip", "prio", "1",
    "u32", "match", "ip", "src", `${net.gatewayIp}/32`, "match", "ip", "sport", "4000", "0xffff", "flowid", "1:1",
  );
  return [
    ["ip", "link", "add", IFB, "type", "ifb"],
    ["ip", "link", "set", IFB, "up"],
    ...root(net.guestIf),
    hotelTv,
    tc("qdisc", "del", "dev", net.guestIf, "ingress"),
    tc("qdisc", "add", "dev", net.guestIf, "handle", "ffff:", "ingress"),
    tc(
      "filter", "add", "dev", net.guestIf, "parent", "ffff:", "protocol", "ip",
      "u32", "match", "u32", "0", "0", "action", "mirred", "egress", "redirect", "dev", IFB,
    ),
    ...root(IFB),
  ];
}

/** Whether a setup command may fail without stopping the setup (it removes or creates what may already be in that state). */
export function isBestEffort(cmd: string[]): boolean {
  return cmd.includes("del") || (cmd[0] === "ip" && cmd[2] === "add");
}

function classArgs(verb: "add" | "change", dev: string, hex: string, kbps: number) {
  return tc("class", verb, "dev", dev, "parent", "1:", "classid", `1:${hex}`, "htb", "rate", `${kbps}kbit`, "ceil", `${kbps}kbit`);
}

export function tcAddDevice(net: GuestNet, e: AllowEntry): string[][] {
  const minor = classMinor(e.ip, net.subnet);
  const hex = minor.toString(16);
  const side = (dev: string, kbps: number, dir: "dst" | "src") => [
    classArgs("add", dev, hex, kbps),
    tc("qdisc", "add", "dev", dev, "parent", `1:${hex}`, "fq_codel"),
    tc("filter", "add", "dev", dev, "parent", "1:", "protocol", "ip", "prio", String(minor), "u32", "match", "ip", dir, `${e.ip}/32`, "flowid", `1:${hex}`),
  ];
  return [...side(net.guestIf, e.downKbps, "dst"), ...side(IFB, e.upKbps, "src")];
}

export function tcChangeDevice(net: GuestNet, e: AllowEntry): string[][] {
  const hex = classMinor(e.ip, net.subnet).toString(16);
  return [classArgs("change", net.guestIf, hex, e.downKbps), classArgs("change", IFB, hex, e.upKbps)];
}

export function tcDelDevice(net: GuestNet, ip: string): string[][] {
  const minor = classMinor(ip, net.subnet);
  const hex = minor.toString(16);
  return [net.guestIf, IFB].flatMap((dev) => [
    tc("filter", "del", "dev", dev, "parent", "1:", "prio", String(minor)),
    tc("class", "del", "dev", dev, "classid", `1:${hex}`),
  ]);
}
