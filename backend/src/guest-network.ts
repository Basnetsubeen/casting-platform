import { readFileSync, statSync } from "node:fs";
import { isIPv4 } from "node:net";
import { dirname, join } from "node:path";

type Policy = { subnets?: string[]; headends?: string[]; active: string; protected: string[] };
const legacy = { active: "10.10.20.0/24", protected: ["10.10.20.0/24"] };
let cached: { key: string; policy: Policy } | undefined;

// The network service publishes this small file atomically before activating any guest NIC.
// The old and new subnets both stay private while the administrator tests a change.
function current(): Policy | null {
  const socket = process.env.NETWORK_CONFIG_SOCKET_PATH;
  const required = process.env.REQUIRE_GUEST_POLICY === "1";
  if (!socket) return required ? null : legacy;
  const file = join(dirname(socket), "guest-network.json");
  try {
    const info = statSync(file, { bigint: true });
    const key = file + ":" + info.ino + ":" + info.ctimeNs;
    if (cached?.key === key) return cached.policy;
    const policy = JSON.parse(readFileSync(file, "utf8")) as Policy;
    if (
      !Array.isArray(policy.protected) ||
      !policy.protected.includes(policy.active) ||
      (policy.subnets !== undefined &&
        (!Array.isArray(policy.subnets) ||
          !policy.subnets.includes(policy.active) ||
          !policy.subnets.every((s) => policy.protected.includes(s)))) ||
      !policy.protected.every((c) => {
        const [ip, prefix, ...extra] = c.split("/");
        return (
          !extra.length &&
          isIPv4(ip) &&
          /^([12][0-9])$/.test(prefix) &&
          Number(prefix) >= 16 &&
          Number(prefix) <= 27
        );
      })
    )
      return null;
    cached = { key, policy };
    return policy;
  } catch (e) {
    return !required && (e as NodeJS.ErrnoException).code === "ENOENT" ? legacy : null;
  }
}
function inSubnet(ip: string, cidr: string) {
  const [base, bits] = cidr.split("/");
  const host = ip.replace(/^::ffff:/i, "");
  if (!isIPv4(host)) return false;
  const network = (text: string) =>
    text.split(".").reduce((n, x) => n * 256 + Number(x), 0) >>> (32 - Number(bits));
  return network(host) === network(base);
}
export function fromGuestWifi(ip: string): boolean {
  const policy = current();
  return !policy || policy.protected.some((c) => inSubnet(ip, c));
}
/** Like fromGuestWifi, but false when the network settings can't be read, so a fault there can't lock staff out. */
export function knownGuest(ip: string): boolean {
  return !!current()?.protected.some((c) => inSubnet(ip, c));
}
export function inGuestSubnet(ip: string): boolean {
  const policy = current();
  return !!policy && isIPv4(ip) && (policy.subnets ?? [policy.active]).some((c) => inSubnet(ip, c));
}

// Prevent a previously selected headend port from following a reassignment to guest or PMS.
export function allowedHeadend(name: string): boolean {
  const policy = current();
  if (!policy) return false;
  return policy.headends === undefined
    ? process.env.REQUIRE_GUEST_POLICY !== "1"
    : Array.isArray(policy.headends) && policy.headends.includes(name);
}

export function headendRevision() {
  const policy = current();
  return policy ? (policy.headends?.join(",") ?? "legacy") : "unavailable";
}
