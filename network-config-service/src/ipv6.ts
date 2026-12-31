import { isIPv6 } from "node:net";
import type { CommandRunner } from "./apply.js";
import type { NetworkdFile } from "./generators/networkd.js";
import type { HotelNetwork, PortsConfig } from "./types.js";

/** An IPv6 address as a number. Null for anything else, including the forms with a zone or an IPv4 address inside. */
export function sixNumber(text: string): bigint | null {
  if (!isIPv6(text) || /[.%]/.test(text)) return null;
  const [head, tail] = text.split("::").map((part) => (part ? part.split(":") : []));
  return [...head, ...Array<string>(8 - head.length - (tail?.length ?? 0)).fill("0"), ...(tail ?? [])].reduce((n, g) => (n << 16n) + BigInt("0x" + g), 0n);
}
export function sixBlock(text: string): { start: bigint; end: bigint; bits: number; exact: boolean } | null {
  const [address, size = "128"] = text.split("/"), n = sixNumber(address), bits = Number(size);
  if (n === null || !(bits >= 1 && bits <= 128)) return null;
  const rest = 1n << BigInt(128 - bits), start = (n / rest) * rest;
  return { start, end: start + rest - 1n, bits, exact: start === n };
}
/** The first half of one network's addresses, such as 2001:db8:40:7. */
const part = (prefix: string, id: number) => {
  const n = (sixBlock(prefix)!.start >> 64n) + BigInt(id);
  return [48n, 32n, 16n, 0n].map((s) => ((n >> s) & 0xffffn).toString(16)).join(":");
};

export function checkSix(c: PortsConfig, inside: HotelNetwork[]): string[] {
  const six = c.ipv6, errors: string[] = [], fail = (msg: string) => { errors.push("IPv6 · " + msg); };
  if (!six) return errors;
  const line = c.ports.find((p) => p.portId === six.wan && p.role === "WAN");
  if (!line) fail("Choose an internet line");
  else if (line.pppoe && six.static) fail("A line that dials in with PPPoE gets its block from the provider, a fixed one too. Choose Given by the provider");
  for (const [what, all] of [["network", six.networks.map((n) => n.network)], ["part", six.networks.map((n) => n.id)]] as const) if (new Set<unknown>(all).size !== all.length) fail("Duplicate " + what);
  for (const { network } of six.networks) {
    const n = inside.find((v) => v.id === network);
    if (!n) fail("Choose networks that exist");
    else if (!n.internet || n.off) fail(network + " has no internet. Turn that on first");
  }
  if (six.static) {
    const block = sixBlock(six.static.prefix), own = sixBlock(six.static.address)!, hop = sixNumber(six.static.gateway), n = sixNumber(six.static.address.split("/")[0]);
    if (!block?.exact || block.bits > 64 || block.start >> 125n !== 1n) fail("Enter the block from the provider, such as 2001:db8:40::/48");
    else {
      if (own.start <= block.end && own.end >= block.start) fail("The line’s own address and the hotel’s block overlap. The provider gives two");
      if (six.networks.some((v) => v.id >= 2 ** (64 - block.bits))) fail("The block is too small for these networks");
    }
    if (hop === null || hop === n) fail("Enter the address of the provider’s router");
  }
  const has = (id: string) => six.networks.some((n) => n.network === id), from = (side: string) => (side.startsWith("zone:") ? (c.zones?.find((z) => "zone:" + z.name === side)?.networks ?? []) : [side]);
  // The list says which devices by IPv4 address. Over IPv6 the same devices would pass.
  for (const [i, r] of (c.rules ?? []).entries())
    if (!r.off && r.action === "drop" && r.sourceList && c.ports.some((p) => p.role === "WAN" && p.portId === r.to) && from(r.from).some(has)) errors.push(`Policy ${i + 1} · It blocks single devices by address, and they could go around it over IPv6. Block the whole network, or turn IPv6 off for it`);
  for (const [i, s] of (c.steering ?? []).entries())
    if (has(s.from) && s.wan !== "best" && s.wan !== six.wan && (s.only || (!s.destinationList && !s.sites && (s.protocol ?? "any") === "any"))) errors.push(`Line rule ${i + 1} · IPv6 uses another line. Choose that line here, or turn IPv6 off for this network`);
  return errors;
}

/** The interface that carries IPv6. A line that dials in has one of its own. */
export const sixLink = (c: PortsConfig) => c.ports.find((p) => p.portId === c.ipv6!.wan)?.interfaceName ?? c.ipv6!.wan;

/** What the provider gave the line and each network. A network without an address has no IPv6 yet. */
export async function sixNow(c: PortsConfig, runner: CommandRunner) {
  if (!c.ipv6) return undefined;
  const ask = async (...args: string[]) => JSON.parse((await runner.run("ip", ["-j", "-6", ...args])).stdout || "[]") as { ifname?: string; dev?: string; gateway?: string; addr_info?: { local?: string; deprecated?: boolean }[] }[];
  const [links, routes] = await Promise.all([ask("addr", "show", "scope", "global"), ask("route", "show", "default")]);
  const at = (id: string) => links.find((l) => l.ifname === id)?.addr_info?.find((a) => !a.deprecated)?.local ?? null;
  const line = sixLink(c);
  return { line: at(line), router: routes.find((r) => r.dev === line)?.gateway ?? null, networks: Object.fromEntries(c.ipv6.networks.map((n) => [n.network, at(n.network)])) };
}

/** Turns IPv6 on in the files of its line and networks. All other files stay as they were. */
export function sixFiles(c: PortsConfig, files: NetworkdFile[]): NetworkdFile[] {
  const six = c.ipv6;
  if (!six) return files;
  const fixed = six.static, uplink = sixLink(c);
  return files.map((f) => {
    const link = /^(?:10|20)-(\w+)\.network$/.exec(f.filename)?.[1], mine = six.networks.find((n) => n.network === link), line = link === uplink;
    if (!mine && !line) return f;
    const auto = line && !fixed;
    const settings = line ? (fixed ? ["Address=" + fixed.address] : /^DHCP=/m.test(f.content) ? [] : ["DHCP=ipv6"])
      : ["IPv6SendRA=yes", ...(fixed ? ["Address=" + part(fixed.prefix, mine!.id) + ":0:0:0:1/64"] : ["DHCPPrefixDelegation=yes"])];
    const sections = auto
      // Names are looked up over IPv4 only, where every protection for them is.
      ? ["[DHCPv6]", "PrefixDelegationHint=::/56", "UseDNS=no", "UseNTP=no", "", "[IPv6AcceptRA]", "DHCPv6Client=always", "UseDNS=no", ""]
      : line
        ? ["[Route]", "Gateway=" + fixed!.gateway, "GatewayOnLink=yes", "", "[Route]", "Destination=" + fixed!.prefix, "Type=unreachable", ""]
        : ["[IPv6SendRA]", "EmitDNS=no", "", ...(fixed ? ["[IPv6Prefix]", "Prefix=" + part(fixed.prefix, mine!.id) + "::/64"] : ["[DHCPPrefixDelegation]", "UplinkInterface=" + uplink, "SubnetId=0x" + mine!.id.toString(16), "Token=static:::1"]), ""];
    const content = f.content.replace("LinkLocalAddressing=no", ["LinkLocalAddressing=ipv6", ...settings].join("\n")).replace("IPForward=ipv4", "IPForward=yes");
    return { ...f, content: (auto ? content.replace("IPv6AcceptRA=no", "IPv6AcceptRA=yes").replace("DHCP=ipv4", "DHCP=yes") : content) + "\n" + sections.join("\n") };
  });
}
