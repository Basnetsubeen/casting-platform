import type { Routing } from "./live-routing.js";
import { z } from "zod";
const slots = z.array(z.number().int().min(1).max(8)).min(1).max(8).optional();
const family = z.enum(["bgp", "ospf", "rip", "eigrp"]);
const selection = { slots, imports: z.array(z.cidrv4()).min(1).max(64) };
const policies = z
  .array(
    z.strictObject({
      from: family,
      to: z.enum(["bgp", "ospf", "rip"]),
      prefixes: z.array(z.cidrv4()).min(1).max(64),
    }),
  )
  .max(6)
  .optional();
const external = z
  .number()
  .int()
  .min(1)
  .max(4294967294)
  .refine((n) => n !== 23456 && n !== 65535);
export const multiFields = {
  slots,
  fast: z.boolean().optional(),
  bfd: z.boolean().optional(),
  bfdAdaptive: z.boolean().optional(),
  bfdIntervalMs: z.union([z.literal(100), z.literal(200)]).optional(),
  additional: z
    .array(
      z.discriminatedUnion("protocol", [
        z.strictObject({
          ...selection,
          protocol: z.literal("bgp"),
          local: external,
          remote: external,
          exports: z.array(z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/)).max(32),
        }),
        z.strictObject({ ...selection, protocol: z.literal("ospf"), area: z.ipv4() }),
        z.strictObject({ ...selection, protocol: z.literal("rip") }),
        z.strictObject({ ...selection, protocol: z.literal("eigrp"), local: z.number().int().min(1).max(65535) }),
      ]),
    )
    .max(3)
    .optional(),
  redistribute: policies,
};

export const transitPeers = z
  .array(
    z.strictObject({
      endpoint: z.ipv4(),
      publicKey: z
        .string()
        .regex(/^[A-Za-z0-9+/]{43}=$/)
        .refine((s) => {
          const bytes = Buffer.from(s, "base64");
          return bytes.toString("base64") === s && bytes.some((b) => b !== 0);
        }),
      remote: z.number().int().positive().max(4294967294).optional(),
    }),
  )
  .min(1)
  .max(8)
  .optional();

export function paths(p: { link: string; peer?: string; peers?: z.infer<typeof transitPeers> }, subnet = "") {
  return (
    p.peers?.map((key, i) => ({
      key,
      link: "aur-r" + (i + 1),
      port: 53101 + i,
      local: "10.254.250." + (4 * i + 1),
      peer: "10.254.250." + (4 * i + 2),
      subnet: "10.254.250." + 4 * i + "/30",
    })) ?? [{ key: undefined, link: p.link, peer: p.peer!, subnet, local: "", port: 0 }]
  );
}

export function programs(p: Routing): Routing[] {
  const { additional, redistribute, ...primary } = p;
  return [
    primary,
    ...(additional ?? []).map((row) => ({
      ...row,
      link: p.link,
      peer: p.peer,
      peers: p.peers,
      fast: p.fast,
      bfd: p.bfd,
      bfdAdaptive: p.bfdAdaptive,
      bfdIntervalMs: p.bfdIntervalMs,
    })),
  ];
}
export const uses = (p: { slots?: number[] }, index: number) => !p.slots || p.slots.includes(index + 1);
export function linksFor(p: Routing) {
  return paths(p).filter((_, i) => uses(p, i));
}
