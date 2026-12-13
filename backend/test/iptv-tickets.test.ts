import { expect, it } from "vitest";
import { Tickets } from "../src/iptv/tickets.js";

const hour = 60 * 60_000;
const clock = () => {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
};

it("issue and check round-trip", () => {
  const tickets = new Tickets();
  const t = tickets.issue("c1", "10.0.0.5", false);
  expect(t).toMatch(/^[\w-]{20,}$/);
  expect(tickets.check(t, "10.0.0.5")).toEqual({ channelId: "c1", phone: false });
  expect(tickets.check("nope", "10.0.0.5")).toBeNull();
  tickets.drop(t);
  expect(tickets.check(t, "10.0.0.5")).toBeNull();
});

it("ticket from another IP is 403", () => {
  const tickets = new Tickets();
  const t = tickets.issue("c1", "10.10.20.7", true);
  expect(tickets.check(t, "10.10.20.8")).toBeNull();
  expect(tickets.check(t, "10.10.20.7")).toEqual({ channelId: "c1", phone: true });
});

it("expires at 6 h for TV and 2 h for phone, at the exact boundary", () => {
  const c = clock();
  const tickets = new Tickets(c.now);
  const tv = tickets.issue("c1", "10.0.0.5", false);
  const phone = tickets.issue("c1", "10.10.20.7", true);
  c.advance(2 * hour - 1);
  expect(tickets.check(phone, "10.10.20.7")).not.toBeNull();
  c.advance(1);
  expect(tickets.check(phone, "10.10.20.7")).toBeNull();
  c.advance(4 * hour - 1);
  expect(tickets.check(tv, "10.0.0.5")).not.toBeNull();
  c.advance(1);
  expect(tickets.check(tv, "10.0.0.5")).toBeNull();
});

it("a third ticket for one IP evicts the first", () => {
  const tickets = new Tickets();
  const [a, b, c] = ["c1", "c2", "c3"].map((id) => tickets.issue(id, "10.0.0.5", false));
  const other = tickets.issue("c1", "10.0.0.6", false);
  expect(tickets.check(a, "10.0.0.5")).toBeNull();
  expect(tickets.check(b, "10.0.0.5")?.channelId).toBe("c2");
  expect(tickets.check(c, "10.0.0.5")?.channelId).toBe("c3");
  expect(tickets.check(other, "10.0.0.6")).not.toBeNull();
});

it("reports tickets that leave by eviction or drop, and knows which channels are still held", () => {
  const left: string[] = [];
  const tickets = new Tickets(Date.now, (id) => left.push(id));
  const a = tickets.issue("c1", "10.0.0.5", false);
  tickets.issue("c2", "10.0.0.5", false);
  tickets.issue("c3", "10.0.0.5", false);
  expect(left).toEqual(["c1"]);
  expect(tickets.hasChannel("c1")).toBe(false);
  expect(tickets.hasChannel("c2")).toBe(true);
  tickets.drop(a); // already gone: no second report
  expect(left).toEqual(["c1"]);
  const b = tickets.issue("c9", "10.0.0.6", true);
  tickets.drop(b);
  expect(left).toEqual(["c1", "c9"]);
});

it("viewers counts distinct IPs that fetched in the last 30 s", () => {
  const c = clock();
  const tickets = new Tickets(c.now);
  const a1 = tickets.issue("c1", "10.0.0.1", false);
  const a2 = tickets.issue("c2", "10.0.0.1", false);
  const b = tickets.issue("c1", "10.0.0.2", false);
  tickets.issue("c1", "10.0.0.3", false); // never fetched
  expect(tickets.viewers()).toBe(0);
  tickets.check(a1, "10.0.0.1");
  tickets.check(a2, "10.0.0.1");
  tickets.check(b, "10.0.0.2");
  expect(tickets.viewers()).toBe(2);
  c.advance(29_999);
  expect(tickets.viewers()).toBe(2);
  tickets.check(b, "10.0.0.2");
  c.advance(1);
  expect(tickets.viewers()).toBe(1);
  tickets.check(a1, "10.0.0.9"); // wrong IP does not count
  expect(tickets.viewers()).toBe(1);
});

it("dropOthers removes this IP's tickets for other channels only", () => {
  const left: string[] = [];
  const tickets = new Tickets(Date.now, (id) => left.push(id));
  const old = tickets.issue("c1", "10.0.0.1", false);
  const same = tickets.issue("c2", "10.0.0.1", false);
  const other = tickets.issue("c1", "10.0.0.2", false);
  // c1 is still held by 10.0.0.2, so nothing is freed; onLeave stays silent (the caller stops what is returned).
  expect(tickets.dropOthers("10.0.0.1", "c2")).toEqual([]);
  expect(tickets.check(old, "10.0.0.1")).toBeNull();
  expect(tickets.check(same, "10.0.0.1")).not.toBeNull();
  expect(tickets.check(other, "10.0.0.2")).not.toBeNull();
  expect(left).toEqual([]);
  tickets.drop(other);
  const mine = tickets.issue("c3", "10.0.0.1", false);
  expect(tickets.dropOthers("10.0.0.1", "c3")).toEqual(["c2"]);
  expect(tickets.check(mine, "10.0.0.1")).not.toBeNull();
});
