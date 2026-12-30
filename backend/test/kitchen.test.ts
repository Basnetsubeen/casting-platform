import net from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { printerSchema, sendTicket, ticket } from "../src/guest-services/kitchen.js";

const servers: net.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });
/** A printer that keeps what it was sent. `answers` gives its reply to each status question. */
async function printer(answers: { offline?: number; paper?: number; done?: number | null } | null) {
  const got: Buffer[] = [];
  const server = net.createServer((s) => { s.on("error", () => undefined); s.on("data", (d) => {
    got.push(d);
    if (!answers) return;
    if (d.includes(Buffer.from([0x10, 4, 2]))) s.write(Buffer.from([answers.offline ?? 0x12, answers.paper ?? 0x12]));
    if (d.includes(Buffer.from([0x1d, 0x72, 1])) && answers.done !== null) s.write(Buffer.from([answers.done ?? 0]));
  }); });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { to: { host: "127.0.0.1", port: (server.address() as net.AddressInfo).port }, text: () => Buffer.concat(got).toString("latin1") };
}
const order = { number: 57, room: "412", createdAt: new Date(2026, 11, 30, 19, 5), dueAt: new Date(2026, 11, 30, 19, 35), note: "No onions", lines: [{ name: "Crème brûlée", qty: 2 }] };

it("writes what the kitchen needs, and nothing a guest typed can control the printer", () => {
  const text = ticket({ ...order, note: "No onions\x1b@\x1dV\x00 \u202eplease" }, 32).toString("latin1");
  for (const part of ["ROOM 412", "Order 57", "19:05", "19:35", "2 x Creme brulee", "No onions@V please"]) expect(text).toContain(part);
  // One start, one cut: the ones in the note are gone.
  expect(text.split("\x1b@").length).toBe(2);
  expect(text.split("\x1dV").length).toBe(2);
  expect(ticket(order, 32, "CANCELLED").toString("latin1")).toContain("CANCELLED");
});

it("breaks a long dish between words, inside the paper", () => {
  const text = ticket({ ...order, note: null, lines: [{ name: "Grilled barramundi with lemon butter, greens and potatoes", qty: 1 }] }, 32).toString("latin1");
  // eslint-disable-next-line no-control-regex
  for (const line of text.replace(/\x1b[@aE!].|\x1d[!V]./g, "").split("\n")) expect(line.length).toBeLessThanOrEqual(32);
  expect(text).toContain("\n  lemon butter");
});

it("counts a ticket as printed once the printer has worked through it", async () => {
  const p = await printer({});
  await sendTicket(p.to, ticket(order, 42), 300);
  expect(p.text()).toContain("ROOM 412");
});

it("doesn't send to a printer without paper or with an open cover", async () => {
  const empty = await printer({ paper: 0x72 }), open = await printer({ offline: 0x16 });
  await expect(sendTicket(empty.to, ticket(order, 42), 300)).rejects.toThrow("out of paper");
  await expect(sendTicket(open.to, ticket(order, 42), 300)).rejects.toThrow("cover is open");
  expect(empty.text() + open.text()).not.toContain("ROOM");
});

it("says when a printer went quiet halfway, because that ticket may exist", async () => {
  const p = await printer({ done: null });
  await expect(sendTicket(p.to, ticket(order, 42), 300)).rejects.toMatchObject({ sent: true });
});

it("prints on a simple printer that never answers questions", async () => {
  const p = await printer(null);
  await sendTicket(p.to, ticket(order, 42), 200);
  await vi.waitFor(() => expect(p.text()).toContain("ROOM 412"));
});

it("only takes an address inside the hotel, on a printer's port", () => {
  const p = { name: "Kitchen", host: "10.10.40.30", port: 9100, menus: [], columns: 42 };
  expect(printerSchema.safeParse(p).success).toBe(true);
  for (const bad of [{ host: "127.0.0.1" }, { host: "8.8.8.8" }, { host: "169.254.169.254" }, { host: "printer.example.com" }, { host: "10.10.40.300" }, { port: 5432 }]) expect(printerSchema.safeParse({ ...p, ...bad }).success).toBe(false);
});
