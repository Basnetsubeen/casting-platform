import { describe, expect, test } from "vitest";
import { DnsWatch, looksRandom, ownedName } from "../src/dns-watch.js";
import { LIBRARY, WEB } from "../src/catalog.js";

/** The way several real malware families make names: a seeded generator, no words. */
function made(n: number, seed = 7) { let x = seed; const next = () => (x = (x * 1103515245 + 12345) % 2147483648); return Array.from({ length: n }, () => Array.from({ length: 12 + (next() % 7) }, () => "abcdefghijklmnopqrstuvwxyz"[Math.floor(next() / 65536) % 26]).join("") + ".com"); }

describe("names made by a program", () => {
  test("most generated names are recognised and very few real ones are", () => {
    const real = [...new Set([...LIBRARY.flatMap((a) => a.domains), ...WEB.filter((c) => ["shopping", "finance", "media", "developers"].includes(c.id)).flatMap((c) => c.domains)])];
    const wrong = real.filter(looksRandom).length / real.length, found = made(2000).filter(looksRandom).length / 2000;
    expect(found).toBeGreaterThan(0.9); expect(wrong).toBeLessThan(0.02);
  });
  test("the part someone owns", () => { expect(["a.b.example.com", "x.example.co.uk", "example.com", "com"].map(ownedName)).toEqual(["example.com", "example.co.uk", "example.com", "com"]); });
});

describe("watching name lookups", () => {
  const setup = () => { let now = 1_800_000_000_000; const w = new DnsWatch(() => now); return { w, later: (ms: number) => { now += ms; } }; };
  test("a device that asks for many made-up names is reported once", () => {
    const { w } = setup(), hits = made(60).map((n) => w.seen("10.0.0.5", n)).filter(Boolean);
    expect(hits).toHaveLength(1); expect(hits[0]).toMatchObject({ kind: "random" });
  });
  test("a few odd names, or the same one again and again, is not enough", () => {
    const { w } = setup();
    expect(made(8).some((n) => w.seen("10.0.0.5", n))).toBe(false);
    expect(Array.from({ length: 500 }, () => w.seen("10.0.0.6", made(1)[0])).some(Boolean)).toBe(false);
  });
  test("names spread over hours are forgotten", () => {
    const { w, later } = setup();
    expect(made(60).some((n) => { later(120_000); return w.seen("10.0.0.5", n); })).toBe(false);
  });
  const long = (i: number) => Buffer.from(`secret file part ${i} of many, read from the disk`).toString("hex").slice(0, 60);
  test("data hidden inside lookups is recognised, with the name that receives it", () => {
    const { w } = setup(), hits = Array.from({ length: 200 }, (_, i) => w.seen("10.0.0.5", `${long(i)}${i}.t.tunnel.example`)).filter(Boolean);
    expect(hits).toEqual([{ kind: "tunnel", name: "tunnel.example" }]);
  });
  test("services known to use long names are left alone", () => {
    const { w } = setup();
    for (const owner of ["sophosxl.net", "in-addr.arpa", "facebook.com", "amazonaws.com"]) expect(Array.from({ length: 200 }, (_, i) => w.seen("10.0.0.5", `${long(i)}${i}.${owner}`)).some(Boolean), owner).toBe(false);
  });
  test("a flood of names can't fill the memory", () => {
    const { w } = setup();
    for (let i = 0; i < 30_000; i++) w.seen(`10.${i % 200}.${i % 250}.${i % 7}`, `${long(i)}${i}.x${i}.example`);
    expect(w.size).toBeLessThanOrEqual(2000);
  });
});
