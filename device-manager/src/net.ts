import net from "node:net";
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

export async function httpJson(url: string, timeoutMs = 3000): Promise<{ status: number; body: unknown } | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const raw = await res.text();
    let body: unknown = raw;
    try {
      body = JSON.parse(raw);
    } catch {
      // keep raw text
    }
    return { status: res.status, body };
  } catch {
    return null;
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
