import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import { beforeEach, describe, expect, it } from "vitest";
import { registerRouterCare, type RouterHands } from "../src/router-care.js";

const MAC = "a4:2b:b0:11:22:33", MIN = 60_000, who = { id: "u1", name: "sam" };
const row = (o: object = {}) => ({ network: "port2", name: "Lobby Wi-Fi", mac: MAC, address: "192.168.0.1", guest: true, own: false, first: 1, last: 1, ...o });

describe("a stranger's router that hands out addresses", () => {
  let app: FastifyInstance, now: number, kept: unknown, care: ReturnType<typeof registerRouterCare>, asked: string[];
  let servers: { at: number; searched: string[]; found: ReturnType<typeof row>[] } | null, refuse: string | null, off: { mac: string }[];
  const at = { name: "Floor 2 switch", port: "gi1/7", label: "Room 218" };
  const hands: RouterHands = {
    servers: async () => servers, where: async () => at, closed: async () => off,
    close: async (mac, careful) => { asked.push(`close ${mac} ${careful}`); if (refuse) throw new Error(refuse); off = [{ mac: mac.toUpperCase() }]; return at; },
    reopen: async (mac) => { asked.push("open " + mac); off = []; },
  };
  const db = { siteConfig: { findUnique: async () => (kept ? { payload: kept } : null), upsert: async ({ create }: { create: { payload: unknown } }) => { kept = create.payload; } } };
  const turn = (on: boolean) => care.set(on), seen = (...found: ReturnType<typeof row>[]) => { now += 5 * MIN; servers = { at: now, searched: ["port2", "port5"], found: found.map((f) => ({ ...f, last: now })) }; return care.round(); };
  const items = async () => (await care.review.list()).items, past = async () => (await care.review.list()).past.map((p) => [p.by, p.decision]);
  beforeEach(() => { now = 1_800_000_000_000; kept = null; asked = []; servers = null; refuse = null; off = []; app = Fastify(); app.register(sensible); care = registerRouterCare(app, db as never, hands, () => now); });

  it("only reports it until the hotel allows more, and says where it is", async () => {
    await seen(row());
    expect(asked).toEqual([]);
    const [i] = await items();
    expect(i).toMatchObject({ product: "gateway", level: "critical", title: "Another device hands out addresses on Lobby Wi-Fi" });
    expect(i.facts).toContainEqual({ label: "Plugged into", value: "Floor 2 switch, gi1/7 (Room 218)" });
    expect(i.choices.map((c) => c.id)).toEqual(["close", "trust", "leave"]);
    expect(JSON.stringify(i.alert)).not.toMatch(/Lobby|a4:2b|218/);
    await care.review.decide(i.id, "close", who, "");
    expect(asked).toEqual([`close ${MAC} false`]);
    expect((await items())[0]).toMatchObject({ title: "A socket is switched off: Floor 2 switch, gi1/7 (Room 218)" });
  });

  it("switches its socket off by itself, once, and waits for a person to switch it on", async () => {
    await turn(true); await seen(row());
    expect(asked).toEqual([`close ${MAC} true`]);
    await seen(); await seen();
    expect(asked).toHaveLength(1);
    const [i] = await items();
    expect(i.choices.map((c) => c.id)).toEqual(["open", "keep"]);
    await care.review.decide(i.id, "keep", who, "guest leaves Friday");
    expect((await items())[0].settled).toMatchObject({ by: "sam", note: "guest leaves Friday" });
    await care.review.decide(i.id, "open", who, "");
    expect(asked.at(-1)).toBe("open " + MAC); expect(await items()).toEqual([]);
    expect(await past()).toEqual([["sam", "Socket on again"], ["sam", "Left off"], ["Aurora", "Socket switched off"]]);
  });

  it("never acts by itself on a hotel network or on a loop, and never on silence", async () => {
    await turn(true); await seen(row({ network: "port5", name: "Office", guest: false }), row({ own: true, mac: "02:00:00:00:00:01" }));
    expect(asked).toEqual([]);
    const all = await items();
    expect(all.map((i) => i.title).sort()).toEqual(["A cable makes a loop on Lobby Wi-Fi", "Another device hands out addresses on Office"]);
    expect(all.find((i) => i.title.includes("loop"))!.choices.map((c) => c.id)).toEqual(["leave"]);
    servers = null; await care.round();
    expect(await items()).toHaveLength(2);
    // Found by a search that looked elsewhere: still nothing known about this network.
    now += MIN; servers = { at: now, searched: ["port9"], found: [] }; await care.round();
    expect(await items()).toHaveLength(2);
    await seen();
    expect(await items()).toEqual([]); expect(await past()).toEqual([["Aurora", "Gone by itself"], ["Aurora", "Gone by itself"]]);
  });

  it("tries again while the switch can't say where it is, then leaves it to people", async () => {
    await turn(true); refuse = "It isn’t known which socket this is plugged into.";
    for (let n = 0; n < 9; n++) await seen(row());
    expect(asked).toHaveLength(6);
    expect((await items())[0].detail).toContain("isn’t known which socket");
    await care.round(); // the same search again
    expect(asked).toHaveLength(6);
  });

  it("notices when the router moved to another socket", async () => {
    await turn(true); await seen(row());
    now += MIN; servers = { ...servers!, found: [row({ last: now })] }; await care.round(); // it was heard just before the socket went off
    expect(asked).toHaveLength(1);
    now += 10 * MIN; await seen(row());
    expect(asked).toHaveLength(2);
  });

  it("leaves the hotel's own server alone for good, and gives its socket back", async () => {
    await turn(true); await seen(row());
    await care.review.decide((await items())[0].id, "trust", who, "").catch((e: Error) => expect(e.message).toMatch(/answers shown/));
    await care.review.decide((await items())[0].id, "open", who, "");
    await turn(false); await seen(row()); await care.review.decide((await items())[0].id, "trust", who, "");
    await turn(true); await seen(row());
    expect(await items()).toEqual([]); expect(asked.filter((a) => a.startsWith("close"))).toHaveLength(1);
  });

  it("drops a socket that someone switched on at the switch", async () => {
    await turn(true); await seen(row()); off = []; await seen();
    expect(await items()).toEqual([]);
    expect((await past())[0]).toEqual(["Aurora", "Socket is on again"]);
  });
});
