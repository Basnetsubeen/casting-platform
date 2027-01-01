import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";
import type { CommandRunner } from "./runner.js";

/** Resolves true when a TCP connection to ip:port opens within the timeout. */
export function tcpOpen(ip: string, port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: ip, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** One ICMP echo via the system ping (no raw-socket privileges needed in this process). */
export async function ping(runner: CommandRunner, ip: string, timeoutMs = 2000): Promise<{
  ok: boolean;
  rttMs?: number;
}> {
  const linux = process.platform === "linux";
  const args = linux
    ? ["-c", "1", "-W", String(Math.max(1, Math.round(timeoutMs / 1000))), ip]
    : ["-c", "1", "-t", String(Math.max(1, Math.round(timeoutMs / 1000))), ip];
  const result = await runner.run("ping", args, { timeoutMs: timeoutMs + 1000 });
  if (result.code !== 0) return { ok: false };
  const match = /time[=<]([\d.]+)\s*ms/.exec(result.stdout.toString("utf8"));
  return { ok: true, rttMs: match ? Number(match[1]) : undefined };
}

const MAX_BODY = 64 * 1024;

/** Reads a small answer from a device. Redirects and larger answers are refused: the device is not trusted. */
export async function httpText(url: string, timeoutMs = 3000): Promise<{ status: number; text: string } | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of (res.body ?? []) as AsyncIterable<Uint8Array>) {
      if ((size += part.length) > MAX_BODY) return null;
      parts.push(part);
    }
    return { status: res.status, text: Buffer.concat(parts).toString("utf8") };
  } catch {
    return null;
  }
}

export async function httpJson(url: string, timeoutMs = 3000): Promise<{ status: number; body: unknown } | null> {
  const res = await httpText(url, timeoutMs);
  if (!res) return null;
  try {
    return { status: res.status, body: JSON.parse(res.text) };
  } catch {
    return { status: res.status, body: res.text };
  }
}

/** Run async work over items with at most `limit` in flight. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

export const number = (ip: string) => ip.split(".").reduce((n, v) => n * 256 + Number(v), 0);

/** Where everyone on the TV's own network hears it. A sleeping TV has no address of its own. Null when this device isn't on that network. */
export function wakeAddress(ip: string, cards: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string | null {
  for (const c of Object.values(cards).flat()) {
    if (!c || c.internal || c.family !== "IPv4") continue;
    const size = 2 ** 32 - number(c.netmask), first = Math.floor(number(c.address) / size) * size, last = first + size - 1;
    if (number(ip) > first && number(ip) < last) return [24, 16, 8, 0].map((b) => Math.floor(last / 2 ** b) % 256).join(".");
  }
  return null;
}
/** The standard wake signal: six bytes of 255, then the MAC address sixteen times. */
export const magicPacket = (mac: string) => Buffer.from("ff".repeat(6) + mac.replace(/[^0-9a-f]/gi, "").repeat(16), "hex");

export async function wakeOnLan(mac: string, ip: string): Promise<{ ok: boolean; message: string }> {
  const to = wakeAddress(ip);
  if (!to) return { ok: false, message: "This device has no address on the TV's network, so the wake signal can't reach it." };
  const socket = dgram.createSocket("udp4"), send = () => new Promise<void>((done, fail) => socket.send(magicPacket(mac), 9, to, (e) => (e ? fail(e) : done())));
  try {
    await new Promise<void>((done, fail) => { socket.once("error", fail); socket.bind(0, done); });
    socket.setBroadcast(true);
    // Nothing answers it, and a busy Wi-Fi can lose one.
    for (let i = 0; i < 3; i++) await send();
    return { ok: true, message: "Wake signal sent. The TV doesn't confirm it." };
  } catch (e) { return { ok: false, message: "The wake signal could not be sent: " + (e as Error).message }; } finally { socket.close(); }
}
