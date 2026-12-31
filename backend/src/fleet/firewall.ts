import { z } from "zod";

// Both the hub and the separate host process validate before using any part of a rule.
const prefix = z.union([z.ipv4(), z.cidrv4()]).refine(value => {
  const [ip, length = "32"] = value.split("/");
  const base = ip.split(".").reduce((sum, octet) => sum * 256 + Number(octet), 0);
  return Number(length) >= 8 && base % 2 ** (32 - Number(length)) === 0;
}, "Use a network address with a prefix of /8 to /32, or a single IPv4 address.");
const rule = z.strictObject({
  zone: z.enum(["guest", "hotel", "wan"]),
  protocol: z.enum(["any", "tcp", "udp"]),
  port: z.number().int().min(1).max(65535).optional(),
  action: z.enum(["count", "drop"]),
}).refine(r => r.port === undefined || r.protocol !== "any", "Select TCP or UDP for a port.");

export const firewall = z.array(z.strictObject({
  name: z.string().trim().min(1).max(48).regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/),
  addresses: z.array(prefix).min(1).max(64),
  rules: z.array(rule).min(1).max(12),
})).max(120).optional();
