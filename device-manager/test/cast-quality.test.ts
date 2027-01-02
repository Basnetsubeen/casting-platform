import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CastLive, dayOf } from "../src/cast-live.js";
import { CastQuality, judge } from "../src/cast-quality.js";
import { castTest } from "../src/cast-test.js";
import { decodeCastMessage, encodeCastMessage, NS, splitFrames } from "../src/castv2.js";
import { DeviceStore } from "../src/store.js";

const MEDIA = "urn:x-cast:com.google.cast.media", dir = mkdtempSync(join(tmpdir(), "cast-q-"));
beforeAll(() => { execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=test", "-days", "1", "-keyout", join(dir, "k"), "-out", join(dir, "c")], { stdio: "ignore" }); });
const off: (() => unknown)[] = [];
afterEach(async () => { for (const f of off.splice(0)) await f(); });

type How = { app?: string; opens?: boolean; loads?: boolean; stuck?: boolean; stall?: boolean; guest?: boolean };
/** A pretend Chromecast with a media player: opens it, loads the clip, and says how far it got. */
async function receiver(how: How = {}) {
  const unit = { how, app: how.app ? { appId: "X" + how.app, displayName: how.app, sessionId: "guest" } : null as object | null, still: "", urls: [] as string[], stopped: [] as string[], sockets: new Set<tls.TLSSocket>(), n: 0, playing: 0, asks: 0 };
  const status = () => ({ type: "RECEIVER_STATUS", requestId: 0, status: { applications: [unit.app ?? { appId: "E8C28D3C", isIdleScreen: true }], volume: { level: 0.5 } } });
  const say = (body: object, s?: tls.TLSSocket, namespace: string = NS.receiver, sourceId = "receiver-0") => (s ? [s] : [...unit.sockets]).forEach((x) => x.write(encodeCastMessage({ sourceId, destinationId: "*", namespace, payload: JSON.stringify(body) })));
  const server = tls.createServer({ key: readFileSync(join(dir, "k")), cert: readFileSync(join(dir, "c")) }, (s) => {
    unit.sockets.add(s); s.on("error", () => 0); s.on("close", () => unit.sockets.delete(s));
    let rest: Buffer = Buffer.alloc(0);
    s.on("data", (part) => { const r = splitFrames(Buffer.concat([rest, part])); rest = r.rest;
      for (const m of r.frames.map(decodeCastMessage)) {
        const q = JSON.parse(m.payload);
        if (m.namespace === NS.heartbeat && q.type === "PING") say({ type: "PONG" }, s, NS.heartbeat);
        if (m.namespace === NS.receiver) {
          if (q.type === "LAUNCH" && unit.how.opens !== false) unit.app = { appId: q.appId, displayName: "Default Media Receiver", sessionId: "t" + ++unit.n, transportId: "t" + unit.n };
          if (q.type === "LAUNCH") unit.playing = 0;
          if (q.type === "STOP") { unit.stopped.push(q.sessionId); if ((unit.app as { sessionId?: string } | null)?.sessionId === q.sessionId) unit.app = null; }
          say(status());
        }
        if (m.namespace === MEDIA && q.type === "LOAD") {
          unit.urls.push(q.media.contentId);
          if (unit.how.loads === false) say({ type: "LOAD_FAILED", requestId: q.requestId }, s, MEDIA, m.destinationId);
          else { unit.playing = Date.now(); unit.asks = 0; }
          // Real ones put the title here, for every phone to see.
          if (unit.app && unit.playing && q.media.metadata?.title) { Object.assign(unit.app, { statusText: "Casting: " + q.media.metadata.title }); unit.still = q.media.contentId; say(status()); }
          if (unit.how.guest) setTimeout(() => { unit.app = { appId: "Netflix", displayName: "Netflix", sessionId: "guest" }; say(status()); }, 60);
        }
        if (m.namespace === MEDIA && q.type === "GET_STATUS" && unit.playing) {
          const state = unit.how.stall && ++unit.asks === 2 ? "BUFFERING" : unit.still ? "PAUSED" : "PLAYING";
          say({ type: "MEDIA_STATUS", status: [{ playerState: state, media: { contentId: unit.still }, currentTime: unit.how.stuck ? 0 : (Date.now() - unit.playing) / 1000 }] }, s, MEDIA, m.destinationId);
        }
      } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  off.push(() => { unit.sockets.forEach((s) => s.destroy()); server.close(); });
  return { unit, say: () => say(status()), port: (server.address() as AddressInfo).port, drop: () => unit.sockets.forEach((s) => s.destroy()) };
}
const clip = (server: string) => `http://${server}:5173/cast-test.mp4`;
const run = async (how: How) => { const r = await receiver(how); return { r, result: await castTest("127.0.0.1", clip, { port: r.port, watchMs: 900, openMs: 400 }) }; };

describe("the casting test", () => {
  it("plays the clip from the address the Chromecast reached us on, and closes its own player", async () => {
    const { r, result } = await run({});
    expect(result).toMatchObject({ ok: true, step: null, stalls: 0 });
    expect(result.openMs).not.toBeNull(); expect(result.playMs).not.toBeNull();
    expect(r.unit.urls).toEqual(["http://127.0.0.1:5173/cast-test.mp4"]);
    await vi.waitFor(() => expect(r.unit.stopped).toEqual(["t1"]));
  });
  it("counts a pause to load", async () => { expect((await run({ stall: true })).result).toMatchObject({ ok: true, stalls: 1 }); });
  it("says where it stopped", async () => {
    const [open, play, steady] = await Promise.all([run({ opens: false }), run({ loads: false }), run({ stuck: true })]);
    expect([open, play, steady].map((v) => [v.result.ok, v.result.step])).toEqual([[false, "open"], [false, "play"], [false, "steady"]]);
    await vi.waitFor(() => expect(steady.r.unit.stopped).toEqual(["t1"]));
    expect((await castTest("127.0.0.1", clip, { port: 1 })).step).toBe("reach");
  });
  it("never touches what a guest casts, before or during the test", async () => {
    const [before, during] = await Promise.all([run({ app: "Netflix" }), run({ guest: true })]);
    expect(before.result.step).toBe("busy"); expect(before.r.unit.urls).toEqual([]);
    expect(during.result.step).toBe("interrupted");
    await new Promise((r) => setTimeout(r, 250));
    expect([...before.r.unit.stopped, ...during.r.unit.stopped]).toEqual([]);
  });
});

describe("casting quality", () => {
  const day = (over = {}) => ({ cast: 36_000, cuts: 0, reply: [200, 10] as [number, number], wifi: [-600, 10] as [number, number], ...over });
  it("scores what guests notice and names the reasons, worst first", () => {
    expect(judge([day()], null)).toMatchObject({ score: 100, reasons: [], replyMs: 20, wifi: -60 });
    expect(judge([], null).score).toBeNull(); // nothing known is not the same as good
    expect(judge([day({ cuts: 3, wifi: [-800, 10] })], null)).toMatchObject({ score: 45, reasons: ["cuts", "wifi-weak"] });
    const failed = { at: 1, ok: false, step: "play" as const, openMs: 1, playMs: null, stalls: 0, message: "" };
    expect(judge([day({ reply: [5000, 10] })], failed)).toMatchObject({ score: 30, reasons: ["test-failed", "slow"] });
  });
  it("counts a cast that dropped and came back, but not a TV switched off, and leaves its own test out of everything", async () => {
    let t = new Date(2026, 11, 25, 12).getTime();
    const u = await receiver({ app: "YouTube" }), store = new DeviceStore(join(dir, "devices.json")), file = join(dir, "q.json"), quality = new CastQuality(file, dayOf, () => t);
    await store.mutate((d) => { d.devices.push({ id: "a", name: "Room 101", kind: "cast-dongle", platform: "chromecast", brand: "Google", roomNumber: "101", ip: "127.0.0.1", castBuiltIn: true, createdAt: "", updatedAt: "", state: { status: "online", checks: [], wifiSignal: -58 } } as never); });
    const live = new CastLive(store, join(dir, "c.json"), { port: () => u.port, now: () => t, quality, clip, watchMs: 600 });
    off.push(() => live.stop());
    live.sync();
    const now = () => live.quality().devices[0], casting = (v: boolean) => vi.waitFor(() => expect(now().casting).toBe(v), { timeout: 5000 });
    await casting(true);
    t += 15_000; live.tick();
    u.drop(); await casting(false); t += 5000; await casting(true); // two seconds later the link is back
    expect(now()).toMatchObject({ cuts: 1, wifi: -58 });
    u.drop(); await casting(false); t += 30 * 60_000; await casting(true);
    expect(now().cuts).toBe(1);
    expect((await live.test("a", "dev"))).toMatchObject({ step: "busy" });
    expect(now().test).toBeNull();
    u.unit.app = null; u.say(); await casting(false);
    const starts = JSON.stringify(live.usage(1).map((d) => Object.keys(d.apps)));
    await live.setRules({ ...live.rules, everyone: { ...live.rules.everyone, apps: { mode: "only", names: ["YouTube"] } } }, "dev"); // would close our player
    const [first, second] = await Promise.all([live.test("a", "dev"), live.test("a", "dev")]);
    expect(first).toMatchObject({ ok: true }); expect(second).toBe("busy");
    expect(JSON.stringify(live.usage(1).map((d) => Object.keys(d.apps)))).toBe(starts);
    expect(now().test).toMatchObject({ ok: true });
    expect(store.events()[0]).toMatchObject({ type: "test", level: "info" });
    expect(await live.test("gone", "dev")).toBe("unknown");
    await quality.save();
    const again = new CastQuality(file, dayOf, () => t); await again.load();
    expect(again.view("a")).toMatchObject({ cuts: 1, test: { ok: true } });
  }, 15_000);
  it("blames no room when many drop at once, which is a switch, the server or the internet", async () => {
    let t = new Date(2026, 11, 25, 12).getTime();
    const u = await receiver({ app: "YouTube" }), lone = await receiver({ app: "YouTube" }), store = new DeviceStore(join(dir, "many.json")), quality = new CastQuality(join(dir, "many-q.json"), dayOf, () => t);
    const ids = ["a", "b", "c", "d", "e", "f"];
    await store.mutate((d) => { for (const id of ids) d.devices.push({ id, name: id, kind: "cast-dongle", platform: "chromecast", brand: "Google", roomNumber: id, ip: "127.0.0.1", castBuiltIn: true, createdAt: "", updatedAt: "", state: { status: "online" } } as never); });
    const live = new CastLive(store, join(dir, "many-c.json"), { port: (d) => (d.id === "f" ? lone.port : u.port), now: () => t, quality });
    off.push(() => live.stop());
    live.sync();
    const all = (v: number) => vi.waitFor(() => expect(live.quality().devices.filter((d) => d.casting)).toHaveLength(v), { timeout: 5000 }), cuts = () => live.quality().devices.map((d) => d.cuts);
    await all(6);
    u.drop(); await all(1); t += 5000; await all(6);
    expect(cuts()).toEqual([0, 0, 0, 0, 0, 0]);
    t += 10 * 60_000;
    lone.drop(); await all(5); t += 5000; await all(6);
    expect(cuts()).toEqual([0, 0, 0, 0, 0, 1]);
  }, 15_000);
});

describe("the hotel’s page on a Chromecast", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  async function room(how: How = {}, over: object = {}) {
    const u = await receiver(how), store = new DeviceStore(join(mkdtempSync(join(tmpdir(), "page-")), "d.json"));
    await store.mutate((d) => { d.devices.push({ id: "a", name: "Room 101", kind: "cast-dongle", platform: "chromecast", brand: "Google", roomNumber: "101", ip: "127.0.0.1", createdAt: "", updatedAt: "", state: { status: "online", checks: [] }, ...over } as never); });
    const open = () => { const live = new CastLive(store, join(dir, "page.json"), { port: () => u.port, clip, watchMs: 600 }); off.push(() => live.stop()); live.sync(); return live; };
    const live = open();
    await vi.waitFor(() => expect(live.view().devices[0].live).toBe(true));
    return { u, live, open };
  }
  it("stays on screen, is renewed in place, and is never taken for a guest casting", async () => {
    const { u, live, open } = await room();
    expect(live.pages()).toEqual([{ id: "a", name: "Room 101", room: "101", ip: "127.0.0.1", busy: false, page: false }]);
    expect(await live.show("a", svg)).toMatchObject({ shown: true });
    expect(u.unit.urls).toEqual(["data:image/svg+xml;base64," + Buffer.from(svg).toString("base64")]);
    await vi.waitFor(() => expect(live.pages()[0]).toMatchObject({ busy: false, page: true }));
    expect(await live.show("a", svg.replace("/>", "></svg>"))).toMatchObject({ shown: true });
    expect(u.unit.stopped).toEqual([]);
    expect(live.view().devices[0].app).toBeNull();
    expect(live.usage(1)[0].apps).toEqual({});
    // A restarted service knows its own page again.
    const again = open();
    await vi.waitFor(() => expect(again.pages()[0]).toMatchObject({ busy: false, page: true }));
  });
  it("makes way for the casting test, and goes at checkout", async () => {
    const { u, live } = await room();
    await live.show("a", svg);
    u.unit.still = "";
    expect(await live.test("a", "dev")).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(live.pages()[0]).toMatchObject({ page: false }));
    await live.show("a", svg);
    await vi.waitFor(() => expect(live.pages()[0].page).toBe(true));
    await live.ended("101");
    await vi.waitFor(() => expect(live.pages()[0]).toMatchObject({ busy: false, page: false }));
  });
  it("never takes over from a guest, also one who casts through the same player", async () => {
    const { u, live } = await room({ app: "Netflix" });
    await vi.waitFor(() => expect(live.pages()[0].busy).toBe(true));
    expect(await live.show("a", svg)).toMatchObject({ shown: false });
    u.unit.app = null; u.say(); await vi.waitFor(() => expect(live.pages()[0].busy).toBe(false));
    await live.show("a", svg);
    Object.assign(u.unit.app!, { statusText: "Casting: Holiday film" }); u.say();
    await vi.waitFor(() => expect(live.pages()[0]).toMatchObject({ busy: true, page: false }));
    expect(await live.show("a", svg)).toMatchObject({ shown: false });
    live.hide("a"); await live.ended("other room");
    await new Promise((r) => setTimeout(r, 250));
    expect(u.unit.stopped).toEqual([]);
    expect(u.unit.urls).toHaveLength(1);
  });
  it("leaves nothing behind when the page does not load, and keeps away from TVs", async () => {
    const { u, live } = await room({ loads: false });
    expect(await live.show("a", svg)).toMatchObject({ shown: false });
    await vi.waitFor(() => expect(u.unit.stopped).toEqual(["t1"]));
    const tv = await room({}, { platform: "androidtv", castBuiltIn: true });
    expect(tv.live.pages()).toEqual([]);
    expect(await tv.live.show("a", svg)).toBe("unknown");
    expect(tv.u.unit.urls).toEqual([]);
  });
});
