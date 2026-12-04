import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Outbox } from "../src/outbox.js";
import type { PmsEventBody } from "../src/types.js";

const ev = (room: string): PmsEventBody => ({ type: "checkOut", room, reservationId: "r" });
const file = () => join(mkdtempSync(join(tmpdir(), "outbox-")), "outbox.jsonl");

describe("Outbox", () => {
  it("numbers events and returns them after a sequence", () => {
    const o = new Outbox(file());
    o.push(ev("1")); o.push(ev("2")); o.push(ev("3"));
    expect(o.after(0).map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(o.after(2)).toHaveLength(1);
  });

  it("keeps unacknowledged events and the sequence across a restart", async () => {
    const f = file();
    const o = new Outbox(f);
    o.push(ev("1")); o.push(ev("2"));
    await o.ack(1);
    const o2 = new Outbox(f);
    await o2.load();
    expect(o2.after(0).map((e) => e.seq)).toEqual([2]);
    expect(o2.push(ev("3")).seq).toBe(3);
  });

  it("drops the oldest events past the cap", () => {
    const o = new Outbox(file(), 3);
    for (let i = 0; i < 5; i++) o.push(ev(String(i)));
    expect(o.after(0).map((e) => e.seq)).toEqual([3, 4, 5]);
  });

  it("keeps the file bounded when events past the cap are dropped", async () => {
    const f = file();
    const o = new Outbox(f, 3);
    const lines = () => readFileSync(f, "utf8").trim().split("\n").length;
    const sizes: number[] = [];
    for (let i = 0; i < 8; i++) { o.push(ev(String(i))); sizes.push(lines()); }
    // Bounded at 2×cap (+ header), but not rewritten on every push past the cap.
    expect(Math.max(...sizes)).toBeLessThanOrEqual(7);
    expect(sizes.slice(3)).not.toEqual([4, 4, 4, 4, 4]);
    const o2 = new Outbox(f, 3);
    await o2.load();
    expect(o2.after(0).map((e) => e.seq)).toEqual([6, 7, 8]);
    expect(o2.push(ev("9")).seq).toBe(9);
  });

  it("keeps the sequence after everything is acknowledged", async () => {
    const f = file();
    const o = new Outbox(f);
    o.push(ev("1")); o.push(ev("2"));
    await o.ack(2);
    const o2 = new Outbox(f);
    await o2.load();
    expect(o2.push(ev("3")).seq).toBe(3);
  });

  it("repairs a torn last line so the next push survives", async () => {
    const f = file();
    const o = new Outbox(f);
    const first = o.push(ev("1"));
    writeFileSync(f, JSON.stringify(first) + "\n" + '{"type":');
    const o2 = new Outbox(f);
    await o2.load();
    o2.push(ev("2"));
    const o3 = new Outbox(f);
    await o3.load();
    expect(o3.after(0).map((e) => e.seq)).toEqual([1, 2]);
  });
});
