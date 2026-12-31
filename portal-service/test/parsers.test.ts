import { describe, expect, it } from "vitest";
import { parseLeases, parseNeigh, parseTcClassStats } from "../src/parsers.js";

describe("parseLeases", () => {
  it("maps each leased IP to its MAC", () => {
    const text = [
      "1796300000 aa:bb:cc:dd:ee:01 10.10.20.37 iphone 01:aa:bb:cc:dd:ee:01",
      "1796300100 AA:BB:CC:DD:EE:02 10.10.20.38 * *",
      "",
    ].join("\n");
    const leases = parseLeases(text, 1700000000000);
    expect(leases.size).toBe(2);
    expect(leases.get("10.10.20.37")).toBe("aa:bb:cc:dd:ee:01");
    expect(leases.get("10.10.20.38")).toBe("aa:bb:cc:dd:ee:02");
  });

  it("skips malformed lines", () => {
    expect(parseLeases("garbage\n1 2\n").size).toBe(0);
  });
});

describe("parseNeigh", () => {
  it("keeps entries with a MAC that aren't failed", () => {
    const json = JSON.stringify([
      { dst: "10.10.20.40", dev: "port2", lladdr: "aa:bb:cc:dd:ee:02", state: ["REACHABLE"] },
      { dst: "10.10.20.41", dev: "port2", state: ["FAILED"] },
      { dst: "10.10.20.42", dev: "port2", lladdr: "aa:bb:cc:dd:ee:03", state: ["FAILED"] },
    ]);
    const neigh = parseNeigh(json);
    expect([...neigh.entries()]).toEqual([["10.10.20.40", "aa:bb:cc:dd:ee:02"]]);
  });

  it("returns an empty map for empty or broken output", () => {
    expect(parseNeigh("").size).toBe(0);
    expect(parseNeigh("not json").size).toBe(0);
  });
});

describe("parseTcClassStats", () => {
  it("maps class minors (hex in tc) to bytes", () => {
    const json = JSON.stringify([
      { class: "htb", handle: "1:1", root: true, stats: { bytes: 999, packets: 3 } },
      { class: "htb", handle: "1:25", parent: "1:", stats: { bytes: 123456, packets: 90 } },
    ]);
    const stats = parseTcClassStats(json);
    expect(stats.get(1)).toBe(999);
    expect(stats.get(37)).toBe(123456);
  });

  it("returns an empty map for empty output", () => {
    expect(parseTcClassStats("").size).toBe(0);
  });
});

it("reads Aurora HTB text and top-level byte counters",()=>{
 expect(parseTcClassStats("class htb 1:e parent 1:ffff leaf 8009: prio 0 rate 1Kbit \n Sent 2982 bytes 36 pkt (dropped 0, overlimits 0 requeues 0)").get(14)).toBe(2982)
 expect(parseTcClassStats('[{"handle":"1:2a","bytes":34567}]').get(42)).toBe(34567)
})
