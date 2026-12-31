import { Experience } from "../src/alerts/experience.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { control, roomControls } from "../src/room-controls.js";

const config = {
  ROOM_CONTROL_URL: "https://hotel.invalid",
  ROOM_CONTROL_TOKEN: "test-only",
  ROOM_CONTROL_MAP: JSON.stringify({
    "201": {
      lights: { Ceiling: "light.ceiling201", Night: "light.night201", Bath: "light.bath201" },
      scenes: { Cinema: "scene.cinema201" }, climate: "climate.room201",
      tv: "media_player.room201", channels: { "5": "ABC" },
    },
    "202": { lights: { Ceiling: "light.ceiling202" } },
  }),
};

describe("room controls", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("recovers from a delayed controller response with a second read and only one write",async()=>{
    let now=0;
    const x=new Experience(()=>now);
    const ctl=roomControls(config,x);
    const request=vi.fn(async (_:URL, options:RequestInit) =>
      Response.json(options.method==="POST"?[]:{state:now>=45000?"on":"off",attributes:{}}));
    vi.stubGlobal("fetch",request);
    await ctl.send("201",{type:"light",name:"Ceiling",on:true},"stay");
    for(now of [16000,25000,46000,55000]) await x.recoverSilent();
    expect(request.mock.calls.map(([,o])=>o.method??"GET")).toEqual(["POST","GET","GET"]);
    expect(x.evidence([{roomNumber:"201",stayId:"stay"}]).get("201")).toMatchObject([{result:"ok",retried:true}]);
  });

  it("rechecks a silent command without replaying the write", async () => {
    let now=100;
    const x=new Experience(()=>now);
    const ctl=roomControls(config,x);
    const request=vi.fn(async (_:URL, options:RequestInit) =>
      Response.json(options.method==="POST"?[]:{state:"on",attributes:{}}));
    vi.stubGlobal("fetch",request);
    await ctl.send("201",{type:"light",name:"Ceiling",on:true});
    now+=16000;
    await x.recoverSilent(async()=>false);
    expect(request.mock.calls.map(([,o])=>o.method??"GET")).toEqual(["POST","GET"]);
    const stats=x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"});
    expect(stats.paths.find(p=>p.id==="room")).toMatchObject({confirmed:1,recovered:1,pending:0});
  });

  it("requires matching readback in the right room and only retries reads",async()=>{
    const x=new Experience();
    const ctl=roomControls(config,x);
    let on=false, writes=0, reads=0;
    vi.stubGlobal("fetch",vi.fn(async (_:URL,options:RequestInit)=>{
      if(options.method==="POST"){
        if(++writes===2) throw new TypeError("lost reply");
        return Response.json([]);
      }
      if(++reads===1) throw new TypeError("short outage");
      return Response.json({state:on?"on":"off",attributes:{}});
    }));
    const stats=()=>x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"}).paths.find(p=>p.id==="room");
    const cmd={type:"light",name:"Ceiling",on:true} as const;
    await ctl.send("201",cmd);
    await ctl.snapshot("201");
    on=true;
    await ctl.snapshot("202");
    expect(stats()).toMatchObject({pending:1,confirmed:0,retried:1,restored:1});
    await ctl.snapshot("201");
    expect(stats()).toMatchObject({confirmed:1,pending:0});
    await expect(ctl.send("201",cmd)).rejects.toThrow();
    expect(writes).toBe(2);
    expect(stats()?.failed).toBe(1);
    expect(x.fleet([{number:"201",active:true}])?.events).toContainEqual(expect.objectContaining({path:"room",room:"201",result:"failed"}));
  });

  it("rejects invalid targets and duplicate entity assignments", () => {
    expect(() => roomControls({ ...config, ROOM_CONTROL_URL: "http://hotel.invalid" })).toThrow(/HTTPS/);
    expect(() => roomControls({ ...config, ROOM_CONTROL_MAP: config.ROOM_CONTROL_MAP.replace("ceiling202","ceiling201") })).toThrow(/Duplicate/);
    expect(control.safeParse({ type: "scene", name: "Cinema", room: "202" }).success).toBe(false);
    expect(control.safeParse({ type: "temperature", value: 27 }).success).toBe(false);
    expect(control.safeParse({ type: "temperature", value: 21.3 }).success).toBe(false);
  });

  it("dispatches only configured devices and channel IDs in the assigned room", async () => {
    const fetch = vi.fn(async (_url: URL, _options: RequestInit) => Response.json([]));
    vi.stubGlobal("fetch", fetch);
    const ctl = roomControls(config);
    expect(await ctl.send("202", { type: "scene", name: "Cinema" })).toBe(false);
    expect(await ctl.send("201", { type: "channel", number: 10 })).toBe(false);
    expect(await ctl.send("203", { type: "light", name: "Ceiling", on: true })).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    await ctl.send("201", { type: "channel", number: 5 });
    const [url, options] = fetch.mock.calls[0];
    expect(url.pathname).toBe("/api/services/media_player/play_media");
    expect(JSON.parse(String(options.body))).toEqual({ entity_id: "media_player.room201", media_content_id: "ABC", media_content_type: "channel" });
    expect(options.redirect).toBe("error");
  });

  it("uses channel numbers only in opted-in rooms, with local overrides first", async () => {
    const fetch = vi.fn(async (_url: URL, _options: RequestInit) => Response.json([]));
    vi.stubGlobal("fetch", fetch);
    const rooms = JSON.parse(config.ROOM_CONTROL_MAP);
    rooms["201"].tuneByNumber = true;
    rooms["202"].tv = "media_player.room202";
    const ctl = roomControls({ ...config, ROOM_CONTROL_MAP: JSON.stringify(rooms) });
    expect(await ctl.send("202", {type:"channel",number:10})).toBe(false);
    for (const number of [10, 5]) await ctl.send("201", {type:"channel",number});
    expect(fetch.mock.calls.map(([,opts]) => JSON.parse(String(opts.body)).media_content_id)).toEqual(["10","ABC"]);
  });

  it("bounds concurrent reads and isolates missing devices without losing the rest of the room", async () => {
    let concurrent = 0, peak = 0;
    const fetch = vi.fn(async (url: URL) => {
      peak = Math.max(peak, ++concurrent);
      await Promise.resolve();
      concurrent--;
      if (url.pathname.includes("bath")) throw new Error("offline");
      const state = url.pathname.includes("scene.") ? "unknown" : url.pathname.includes("media_player") ? "paused" : "on";
      return Response.json({ state, attributes: { media_content_id: "ABC", volume_level: 0.32, temperature: 21 } });
    });
    vi.stubGlobal("fetch", fetch);
    const snapshot = await roomControls(config).snapshot("201");
    expect(peak).toBeLessThanOrEqual(4);
    expect(fetch.mock.calls.every(([url]) => url.pathname.endsWith("201"))).toBe(true);
    expect(snapshot?.lights.find(l => l.name === "Bath")?.state).toBeNull();
    expect(snapshot?.scenes[0].state).toBe("unknown");
    expect(snapshot?.climate?.temp).toBe(21);
    expect(snapshot?.tv).toMatchObject({ channel: 5, volume: 32, paused: true });
    expect(JSON.stringify(snapshot)).not.toContain("media_player.");
  });

  it("limits property bursts, backs off on outage and recovers without sharing device state", async () => {
    let active = 0, peak = 0, down = false;
    const fetch = vi.fn(async (url: URL) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (down) return new Response(null, { status: 503 });
      return Response.json({ state: url.pathname.endsWith("201") ? "on" : "off", attributes: {} });
    });
    vi.stubGlobal("fetch", fetch);
    const ctl = roomControls(config);
    const burst = () => Promise.all(Array.from({ length: 300 }, (_, i) => ctl.snapshot(i % 2 ? "201" : "202")));
    const rooms = await burst();
    expect(peak).toBeLessThanOrEqual(48);
    expect(rooms.every((room, i) => room?.lights[0].state === (i % 2 ? "on" : "off"))).toBe(true);
    down = true;
    fetch.mockClear();
    expect((await burst()).every(room => room?.lights[0].state === null)).toBe(true);
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(54);
    down = false;
    expect((await ctl.snapshot("201"))?.tv).toBeNull();
    expect((await roomControls(config).snapshot("201"))?.tv).toBeTruthy();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2100);
    try { expect((await ctl.snapshot("201"))?.tv).toBeTruthy(); }
    finally { clock.mockRestore(); }
  });
});
