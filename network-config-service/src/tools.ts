import { spawn } from "node:child_process";
import { Resolver } from "node:dns/promises";
import { z } from "zod";
import type { CommandRunner } from "./apply.js";
import { host } from "./plan.js";

const ours = /^(port[1-8]|pppoe[1-6]|vlan\d{1,4})$/;
const neighbour = z.array(z.object({ dst: z.string(), dev: z.string(), lladdr: z.string().optional(), state: z.array(z.string()).default([]) }));
const route = z.array(z.object({ dst: z.string(), dev: z.string().optional(), gateway: z.string().optional(), metric: z.number().default(0) }));

/** Who the gateway has heard from, and where it sends traffic. Docker's own networks are left out. */
export async function tables(runner: CommandRunner) {
  const ip = async (what: string) => JSON.parse((await runner.run("ip", ["-j", "-4", what, "show"])).stdout || "[]") as unknown;
  const [heard, routes] = await Promise.all([ip("neigh"), ip("route")]);
  return {
    neighbours: neighbour.parse(heard)
      .filter((n) => ours.test(n.dev) && n.lladdr && !n.state.includes("FAILED"))
      .map((n) => ({ address: n.dst, mac: n.lladdr!, port: n.dev, active: n.state.includes("REACHABLE") })),
    routes: route.parse(routes)
      .filter((r) => r.dev && ours.test(r.dev))
      .map((r) => ({ destination: r.dst, gateway: r.gateway ?? null, port: r.dev!, metric: r.metric })),
  };
}

export const lookupSchema = z.object({ name: host }).strict();
export const systemResolve = (name: string) => new Resolver({ timeout: 2000, tries: 2 }).resolve4(name);
export async function lookup(name: string, resolve: (name: string) => Promise<string[]>) {
  const start = performance.now();
  const addresses = await resolve(name).catch(() => []);
  return { name, addresses: addresses.slice(0, 16), ms: Math.round(performance.now() - start) };
}

export const captureSchema = z.object({
  portId: z.enum(["port1", "port2", "port3", "port4", "port5", "port6", "port7", "port8"]),
  seconds: z.number().int().min(1).max(60),
  address: z.ipv4().optional(),
}).strict();

/** Cuts every packet of a recording right after its header, so no page, name or password is ever saved. */
export function headersOnly(pcap: Buffer): Buffer {
  if (pcap.length < 24 || pcap.readUInt32LE(0) !== 0xa1b2c3d4) throw Error("not a recording");
  const out = [pcap.subarray(0, 24)];
  for (let at = 24; at + 16 <= pcap.length; ) {
    const size = pcap.readUInt32LE(at + 8), frame = pcap.subarray(at + 16, at + 16 + size);
    if (frame.length < size) break; // The recording stopped in the middle of a packet.
    let start = 14;
    while (size >= start + 4 && frame.readUInt16BE(start - 2) === 0x8100) start += 4;
    const type = size >= start ? frame.readUInt16BE(start - 2) : 0;
    let keep = type === 0x0806 ? size : start;
    if (type === 0x86dd) keep = start + 40;
    if (type === 0x0800) {
      const ip = start + (size > start ? (frame[start] & 15) * 4 : 0), protocol = size > start + 9 ? frame[start + 9] : 0;
      keep = ip + (protocol === 6 ? (size > ip + 12 ? (frame[ip + 12] >> 4) * 4 : 0) : protocol === 17 || protocol === 1 ? 8 : 0);
    }
    const header = Buffer.from(pcap.subarray(at, at + 16));
    keep = Math.min(keep, size);
    header.writeUInt32LE(keep, 8);
    out.push(header, frame.subarray(0, keep));
    at += 16 + size;
  }
  return Buffer.concat(out);
}

/** 54 bytes are enough for Ethernet, IP and TCP headers. 20,000 packets of that size stay under 2 MB. */
export function capture(command: string, { portId, seconds, address }: z.infer<typeof captureSchema>) {
  return new Promise<Buffer>((resolve, reject) => {
    const args = ["-i", portId, "-n", "-p", "-s", "54", "-c", "20000", "-U", "-w", "-", address ? `(host ${address} and not port 22) or (vlan and host ${address})` : "not port 22"];
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
    const parts: Buffer[] = [];
    let stopped = false;
    const stop = setTimeout(() => { stopped = true; child.kill("SIGINT"); }, seconds * 1000);
    const force = setTimeout(() => child.kill("SIGKILL"), seconds * 1000 + 3000);
    child.stdout.on("data", (part: Buffer) => parts.push(part));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(stop);
      clearTimeout(force);
      try {
        if (code !== 0 && !stopped) throw Error("capture exited with " + code);
        resolve(headersOnly(Buffer.concat(parts)));
      } catch (error) {
        reject(error);
      }
    });
  });
}

type PolicyHits = { packets: number; bytes: number; services?: string[]; other?: string[] };
/** How often each policy matched since the rules were last loaded, by its position in the list, and what a wide one was used for. */
export function parseHits(json: string, kind = "policy"): Record<number, PolicyHits> {
  const hits: Record<number, PolicyHits> = {}, { nftables } = JSON.parse(json) as { nftables: { rule?: { comment?: string; expr: { counter?: { packets: number; bytes: number } }[] }; set?: { name: string; elem?: (string | number | { concat: (string | number)[] })[] } }[] };
  const at = (id: string) => (hits[Number(id)] ??= { packets: 0, bytes: 0 });
  for (const { rule, set } of nftables) {
    const [, noted, what] = (kind === "policy" && set?.name.match(/^policy_(\d+)_(uses|other)$/)) || [];
    if (noted) at(noted)[what === "uses" ? "services" : "other"] = (set!.elem ?? []).map((e) => (typeof e === "object" ? e.concat.join("/") : String(e))).sort();
    const id = rule?.comment?.match(new RegExp(`^${kind} (\\d+)$`))?.[1];
    const counter = rule?.expr.find((e) => e.counter)?.counter;
    if (!id || !counter) continue;
    at(id).packets += counter.packets;
    at(id).bytes += counter.bytes;
  }
  return hits;
}
type Seen = { from: string; to: string; service: string; count: number; ago: number };
const DAY = 86_400;
/** Connections in the last day, newest first: what no policy allowed, and what each watched policy matched. `ago` is in seconds. */
export function parseSeen(json: string) {
  const { nftables } = JSON.parse(json) as { nftables: { set?: { name: string; elem?: { elem: { val: { concat: [string, string, string, number] }; timeout?: number; expires?: number; counter?: { packets: number } } }[] } }[] };
  const read = (set: NonNullable<(typeof nftables)[number]["set"]>): Seen[] => (set.elem ?? []).map(({ elem: { val: { concat: [from, to, protocol, port] }, timeout = DAY, expires = timeout, counter } }) => ({ from, to, service: protocol + "/" + port, count: counter?.packets ?? 0, ago: timeout - expires })).sort((a, b) => a.ago - b.ago).slice(0, 200);
  const sets = nftables.flatMap((v) => v.set ?? []), policies: Record<number, Seen[]> = {};
  for (const set of sets) { const id = /^policy_(\d+)_seen$/.exec(set.name)?.[1]; if (id) policies[Number(id)] = read(set); }
  const refused = sets.find((s) => s.name === "refused");
  return { refused: refused ? read(refused) : [], policies };
}
/** Everything the firewall counts and notes, or nulls when it can't be read. */
export async function policyHits(runner: CommandRunner) {
  return runner.run("nft", ["-j", "list", "table", "inet", "hotelgw"]).then(({ stdout }) => ({ policies: parseHits(stdout), forwards: parseHits(stdout, "forward"), seen: parseSeen(stdout) }), () => ({ policies: null, forwards: null, seen: null }));
}
