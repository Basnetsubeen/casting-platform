import { request as http, type ClientRequest } from "node:http";
import { request as https } from "node:https";

const CONNECTIONS = 6, WARMUP = 1500, PIECE = 25_000_000, BLOCK = Buffer.alloc(65_536);

export interface SpeedOptions { base: string; address?: string; ms?: number; warmup?: number; cap?: number; signal?: AbortSignal }

/**
 * One direction, in megabits a second: several connections at once, ignoring the slow start.
 * `address` is the line's own address, which is what sends the test out on that line.
 */
export async function measure(direction: "down" | "up", { base, address, ms = 8000, warmup = WARMUP, cap = 1_500_000_000, signal }: SpeedOptions) {
  let bytes = 0, before = 0, from = 0, stopped = false, problem = "";
  const open = new Set<ClientRequest>(), start = performance.now();
  const url = new URL(base + (direction === "down" ? "/__down?bytes=" + PIECE : "/__up"));
  let finish = () => {};
  const over = new Promise<void>((r) => { finish = () => { stopped = true; r(); }; });
  const count = (n: number) => {
    bytes += n;
    if (!from && performance.now() - start >= warmup) { from = performance.now(); before = bytes; }
    if (bytes >= cap) finish();
  };
  const once = () => new Promise<void>((done) => {
    const req = (url.protocol === "https:" ? https : http)(url, { method: direction === "down" ? "GET" : "POST", family: 4, localAddress: address, agent: false,
      headers: direction === "up" ? { "content-type": "application/octet-stream", "content-length": PIECE } : {} }, (res) => {
      if (res.statusCode !== 200) { problem = `The test server answered ${res.statusCode}.`; res.destroy(); return; }
      res.on("data", (d: Buffer) => { if (direction === "down") count(d.length); }).on("error", () => {});
    });
    open.add(req);
    req.on("error", () => { problem ||= "The test server could not be reached."; }).on("close", () => { open.delete(req); done(); });
    if (direction === "down") return void req.end();
    let left = PIECE;
    const push = () => {
      if (stopped || req.destroyed) return;
      if (left <= 0) return void req.end();
      const part = left < BLOCK.length ? BLOCK.subarray(0, left) : BLOCK;
      left -= part.length;
      // Counted when the system has taken it, not when it was queued here.
      req.write(part, (error) => { if (!error) { count(part.length); push(); } });
    };
    push();
  });
  const loop = async () => { for (let bad = 0; !stopped && bad < 2; ) { const had = bytes; problem = ""; await once(); if (problem && bytes === had) bad++; } };
  const timer = setTimeout(finish, ms), cancel = () => finish();
  signal?.addEventListener("abort", cancel, { once: true });
  const loops = Promise.all(Array.from({ length: CONNECTIONS }, loop));
  await Promise.race([over, loops]);
  const end = performance.now();
  stopped = true;
  clearTimeout(timer);
  signal?.removeEventListener("abort", cancel);
  for (const r of open) r.destroy();
  await loops;
  // Too short to skip the slow start: a very fast line that reached the cap.
  const seconds = (end - (from || start)) / 1000, moved = from ? bytes - before : bytes;
  if (!moved || seconds <= 0) throw new Error(problem || "Nothing came through.");
  return Math.round((moved * 8) / seconds / 10_000) / 100;
}

export async function speedTest(o: SpeedOptions) {
  return { down: await measure("down", o), up: await measure("up", o) };
}
