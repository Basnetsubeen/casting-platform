import { describe, expect, it } from "vitest";
import { decodeCastMessage, encodeCastMessage, splitFrames, activeApp, hasAppSnapshot, NS } from "../src/castv2.js";
import { adbAdapter, classifyAdb, parseGetprop } from "../src/adapters/adb.js";
import { parseTxt } from "../src/discovery.js";
import { deriveStatus } from "../src/monitor.js";
import { magicPacket, wakeAddress } from "../src/net.js";
import { vendorAdapter } from "../src/adapters/vendor.js";

describe("Cast v2 framing", () => {
  it("requires an explicit idle or identifiable active receiver", () => {
    const app = {appId:"A",sessionId:"s1"};
    expect(hasAppSnapshot({applications:[]})).toBe(true);
    expect(hasAppSnapshot({applications:[app]})).toBe(true);
    expect(hasAppSnapshot({volume:{level:.5}})).toBe(false);
    // What a real Android TV sends with nothing running, in standby and switched on.
    expect(hasAppSnapshot({isStandBy:true,volume:{level:.14}})).toBe(true);
    expect(hasAppSnapshot({isStandBy:false,volume:{level:.14}})).toBe(true);
    expect(hasAppSnapshot({applications:[{appId:"A"}]})).toBe(false);
    expect(hasAppSnapshot({applications:[app,{...app,sessionId:"s2"}]})).toBe(false);
  });
  it("round-trips a message through encode, frame split and decode", () => {
    const payload = JSON.stringify({ type: "GET_STATUS", requestId: 42, note: "é".repeat(200) });
    const framed = encodeCastMessage({ sourceId: "sender-0", destinationId: "receiver-0", namespace: NS.receiver, payload });
    expect(framed.readUInt32BE(0)).toBe(framed.length - 4);
    const { frames, rest } = splitFrames(framed);
    expect(rest.length).toBe(0);
    expect(decodeCastMessage(frames[0])).toEqual({
      sourceId: "sender-0",
      destinationId: "receiver-0",
      namespace: NS.receiver,
      payload,
    });
  });

  it("keeps a partial frame for the next read", () => {
    const a = encodeCastMessage({ sourceId: "s", destinationId: "d", namespace: NS.heartbeat, payload: '{"type":"PING"}' });
    const b = encodeCastMessage({ sourceId: "s", destinationId: "d", namespace: NS.heartbeat, payload: '{"type":"PONG"}' });
    const joined = Buffer.concat([a, b.subarray(0, 5)]);
    const { frames, rest } = splitFrames(joined);
    expect(frames).toHaveLength(1);
    expect(rest.length).toBe(5);
  });

  it("ignores the idle backdrop when picking the active app", () => {
    expect(
      activeApp({ applications: [{ appId: "E8C28D3C", displayName: "Backdrop", isIdleScreen: true }] }),
    ).toBeUndefined();
    expect(activeApp({ applications: [{ appId: "233637DE", displayName: "YouTube" }] })?.displayName).toBe("YouTube");
  });
});

describe("ADB parsing", () => {
  it("reads getprop output", () => {
    const props = parseGetprop("[ro.product.model]: [DVB93]\n[ro.product.manufacturer]: [Changhong]\n[ro.build.version.release]: [11]\n");
    expect(props).toMatchObject({ "ro.product.model": "DVB93", "ro.product.manufacturer": "Changhong", "ro.build.version.release": "11" });
  });

  it("classifies connection states", () => {
    expect(classifyAdb("connected to 10.0.0.5:5555", "device\n", "")).toBe("authorized");
    expect(classifyAdb("failed to authenticate to 10.0.0.5:5555", "", "error: device unauthorized.")).toBe("unauthorized");
    expect(classifyAdb("unable to connect to 10.0.0.5:5555", "", "error: device offline")).toBe("unreachable");
  });
});

describe("a TV's screenshot", () => {
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("picture")]);
  const shot = (screen: Buffer) => adbAdapter.run({ ip: "192.0.2.7" } as never, "screenshot", {}, { adbPath: "adb", runner: { run: async (_cmd: string, args: string[]) =>
    ({ code: 0, stdout: args.includes("screencap") ? screen : Buffer.from("device"), stderr: "", timedOut: false, missing: false }) } } as never);
  it("leaves out what the TV's driver prints before the picture", async () => {
    expect(await shot(Buffer.concat([Buffer.from("open mma dev failed\n"), png]))).toMatchObject({ ok: true, output: png.toString("base64") });
    expect(await shot(png)).toMatchObject({ ok: true, output: png.toString("base64") });
  });
  it("says so when there is no picture", async () => {
    expect(await shot(Buffer.from("open mma dev failed\n"))).toMatchObject({ ok: false, message: "The TV sent no picture." });
  });
});

describe("mDNS TXT", () => {
  it("parses Cast TXT records", () => {
    const txt = parseTxt([Buffer.from("id=abc123"), Buffer.from("md=Chromecast"), Buffer.from("fn=Room 321 TV")]);
    expect(txt).toEqual({ id: "abc123", md: "Chromecast", fn: "Room 321 TV" });
  });
});

describe("status", () => {
  const check = (id: string, ok: boolean | null) => ({ id, label: id, ok, detail: "" });
  it("is offline when nothing answers", () => {
    expect(deriveStatus([check("reachability", false), check("cast-port", false)])).toBe("offline");
  });
  it("is degraded when reachable but a control path fails", () => {
    expect(deriveStatus([check("reachability", true), check("adb-auth", false)])).toBe("degraded");
  });
  it("is online when every applicable check passes", () => {
    expect(deriveStatus([check("reachability", true), check("cast-port", true), check("vendor-control", null)])).toBe("online");
  });
});

describe("switching a sleeping TV on", () => {
  const cards = { vlan30: [{ address: "10.10.30.1", netmask: "255.255.255.0", family: "IPv4", internal: false }], vlan40: [{ address: "10.12.0.1", netmask: "255.255.252.0", family: "IPv4", internal: false }], lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", internal: true }] } as never;
  it("sends the wake signal to everyone on the TV's own network, so a TV without an address hears it", () => {
    expect(wakeAddress("10.10.30.44", cards)).toBe("10.10.30.255");
    expect(wakeAddress("10.12.2.9", cards)).toBe("10.12.3.255");
    expect(wakeAddress("192.168.9.9", cards)).toBeNull();
  });
  it("repeats the TV's own number sixteen times", () => {
    const p = magicPacket("AA:bb:cc:00:11:22");
    expect(p).toHaveLength(102);
    expect(p.subarray(0, 6).toString("hex")).toBe("ffffffffffff");
    expect(p.subarray(96).toString("hex")).toBe("aabbcc001122");
  });
  it("is offered for LG, Samsung and Philips TVs, and says why when it can't be sent", async () => {
    const tv = { id: "1", ip: "192.168.9.9", platform: "lg-webos", mac: "aa:bb:cc:00:11:22" } as never;
    expect(vendorAdapter.actions(tv).map((a) => a.id)).toEqual(["wake"]);
    expect(await vendorAdapter.run(tv, "wake", {}, {} as never)).toMatchObject({ ok: false, message: expect.stringContaining("network") });
    expect(await vendorAdapter.run({ ...(tv as object), mac: undefined } as never, "wake", {}, {} as never)).toMatchObject({ ok: false, message: expect.stringContaining("MAC") });
  });
});
