import { afterEach, describe, expect, it, vi } from "vitest";
import { getTuner } from "../tuner";
import { createHlsTuner } from "../tuner/hls";
import { createHcapTuner, parseSource } from "../tuner/hcap";

afterEach(() => { delete (window as unknown as { hcap?: unknown }).hcap; });

describe("tuner", () => {
  it("getTuner returns the stand-in without window.hcap", () => {
    vi.useFakeTimers();
    const t = getTuner();
    const seen: string[] = [];
    const sources: unknown[] = [];
    t.subscribe((e) => { seen.push(e.type); sources.push((e as { source?: string }).source); });
    t.tune("udp://239.1.1.5:1234");
    expect(document.body.textContent).toContain("Live TV plays on the hotel TV");
    vi.advanceTimersByTime(500);
    expect(seen).toEqual(["playing"]);
    localStorage.setItem("tuner.fail", "udp://239.1.1.5:1234");
    t.tune("udp://239.1.1.5:1234");
    vi.advanceTimersByTime(500);
    expect(seen).toEqual(["playing", "failed"]);
    expect(sources).toEqual(["udp://239.1.1.5:1234", "udp://239.1.1.5:1234"]);
    t.stop();
    expect(document.body.textContent).not.toContain("Live TV plays");
    localStorage.clear();
    vi.useRealTimers();
  });

  it("splits sources into ip and port and maps rtp", () => {
    expect(parseSource("udp://239.1.1.5:1234")).toEqual({ protocol: "udp", ip: "239.1.1.5", port: 1234 });
    expect(parseSource("rtp://239.1.1.6:5004")?.protocol).toBe("rtp");
    expect(parseSource("http://x")).toBeNull();
  });

  it("hcap tuner calls requestChangeCurrentChannel with the right type", () => {
    const calls: Record<string, unknown>[] = [];
    (window as unknown as { hcap: unknown }).hcap = {
      channel: {
        ChannelType: { IP: "IP" },
        IpBroadcastType: { UDP: "UDP", RTP: "RTP" },
        requestChangeCurrentChannel: (o: Record<string, unknown> & { onSuccess(): void }) => { calls.push(o); o.onSuccess(); },
        stopCurrentChannel: vi.fn(),
      },
    };
    const t = createHcapTuner();
    const seen: string[] = [];
    const sources: unknown[] = [];
    t.subscribe((e) => { seen.push(e.type); sources.push((e as { source?: string }).source); });
    t.tune("rtp://239.1.1.5:1234");
    expect(calls[0]).toMatchObject({ channelType: "IP", ip: "239.1.1.5", port: 1234, ipBroadcastType: "RTP" });
    expect(seen).toEqual(["playing"]);
  });

  describe("hcap tune timeout", () => {
    const setup = () => {
      vi.useFakeTimers();
      const calls: { onSuccess(): void; onFailure(): void }[] = [];
      const stop = vi.fn();
      (window as unknown as { hcap: unknown }).hcap = {
        channel: { ChannelType: { IP: "IP" }, IpBroadcastType: { UDP: "UDP", RTP: "RTP" }, requestChangeCurrentChannel: (o: never) => { calls.push(o); }, stopCurrentChannel: stop },
      };
      const t = createHcapTuner();
      const seen: unknown[] = [];
      t.subscribe((e) => seen.push(e));
      return { t, calls, seen };
    };
    afterEach(() => vi.useRealTimers());

    it("no callback within 10 s fails once with no_signal", () => {
      const { t, seen } = setup();
      t.tune("udp://239.1.1.5:1234");
      vi.advanceTimersByTime(9_999);
      expect(seen).toEqual([]);
      vi.advanceTimersByTime(30_000);
      expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "udp://239.1.1.5:1234" }]);
    });

    it("a callback before 10 s means no timeout event", () => {
      const { t, calls, seen } = setup();
      t.tune("udp://239.1.1.5:1234");
      vi.advanceTimersByTime(5_000);
      calls[0].onSuccess();
      vi.advanceTimersByTime(20_000);
      expect(seen.map((e) => (e as { type: string }).type)).toEqual(["playing"]);
    });

    it("a late callback after the timeout, or a second callback, emits nothing more", () => {
      const { t, calls, seen } = setup();
      t.tune("udp://239.1.1.5:1234");
      vi.advanceTimersByTime(10_000);
      calls[0].onSuccess();
      calls[0].onFailure();
      expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "udp://239.1.1.5:1234" }]);
      t.tune("udp://239.1.1.6:1234");
      calls[1].onSuccess();
      calls[1].onFailure();
      expect(seen.slice(1)).toEqual([{ type: "playing", source: "udp://239.1.1.6:1234" }]);
    });

    it("stop() or a retune before 10 s cancels the old timer", () => {
      const { t, seen } = setup();
      t.tune("udp://239.1.1.5:1234");
      t.stop();
      vi.advanceTimersByTime(20_000);
      expect(seen).toEqual([]);
      t.tune("udp://239.1.1.5:1234");
      vi.advanceTimersByTime(6_000);
      t.tune("udp://239.1.1.6:1234");
      vi.advanceTimersByTime(6_000);
      expect(seen).toEqual([]);
      vi.advanceTimersByTime(5_000);
      expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "udp://239.1.1.6:1234" }]);
    });
  });
});

describe("hls tuner", () => {
  const post503 = (message: string) => async () => { throw Object.assign(new Error(message), { status: 503 }); };
  const setup = (fetchTicket: (id: string) => Promise<string | { url: string; converted?: boolean; hasFallback?: boolean }>, controls = false) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("#EXTM3U", { status: 200 })));
    vi.spyOn(HTMLVideoElement.prototype, "canPlayType").mockReturnValue("maybe");
    vi.spyOn(HTMLVideoElement.prototype, "play").mockResolvedValue();
    const t = createHlsTuner({ fetchTicket, controls });
    const seen: unknown[] = [];
    t.subscribe((e) => seen.push(e));
    return { t, seen };
  };
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ""; });

  it("requires presentation on video, ignores superseded frames and exempts radio", async () => {
    const callbacks: Array<() => void> = [];
    const proto = HTMLVideoElement.prototype;
    const saved = Object.getOwnPropertyDescriptor(proto,"requestVideoFrameCallback");
    Object.defineProperty(proto,"requestVideoFrameCallback",{configurable:true,value:(cb:()=>void)=>callbacks.push(cb)});
    try {
      const {t,seen}=setup(async id=>({url:"/watch",kind:id==="radio"?"RADIO" as const:"TV" as const,traceId:id}));
      for (const id of ["first","next","radio"]) {
        t.tune(id);
        await vi.advanceTimersByTimeAsync(10);
        document.querySelector("video")!.dispatchEvent(new Event("playing"));
        if(id==="next") {
          callbacks[0]();
          expect(seen).toEqual([]);
          callbacks[1]();
        }
      }
      expect(seen).toEqual([{type:"playing",source:"next",traceId:"next"},{type:"playing",source:"radio",traceId:"radio"}]);
      t.stop();
    } finally {
      if(saved) Object.defineProperty(proto,"requestVideoFrameCallback",saved);
      else Reflect.deleteProperty(proto,"requestVideoFrameCallback");
    }
  });

  it("still requires a picture after the one unmeasured startup retry", async () => {
    const frames: Array<() => void> = [];
    const fetchTicket = vi.fn().mockResolvedValueOnce({url:"/one",kind:"TV",traceId:"video",recovery:true}).mockResolvedValue({url:"/two"});
    const {t,seen}=setup(fetchTicket);
    t.tune("live");
    const v=document.querySelector("video")!;
    Object.defineProperty(v, "requestVideoFrameCallback", {value:(cb:()=>void)=>frames.push(cb)});
    await vi.advanceTimersByTimeAsync(20);
    v.dispatchEvent(new Event("playing"));
    await vi.advanceTimersByTimeAsync(5100);
    v.dispatchEvent(new Event("playing"));
    frames[0]();
    expect(seen).toEqual([]);
    frames[1]();
    expect(seen).toEqual([{type:"playing",source:"live",traceId:"video",retried:true}]);
    t.stop();
  });
  it.each(["tv", undefined])("recovers a silent compositor with moving audio and no decoder counters (trace %s)", async traceId => {
    const frames: Array<() => void> = [];
    const ticket = vi.fn().mockResolvedValueOnce({url:"/one",kind:"TV",traceId}).mockResolvedValue({url:"/two"});
    const {t,seen}=setup(ticket);
    t.tune("channel");
    const v=document.querySelector("video")!;
    Object.defineProperty(v,"currentTime",{get:()=>Date.now()/1000});
    Object.defineProperty(v,"requestVideoFrameCallback",{value:(cb:()=>void)=>frames.push(cb)});
    const cancel = vi.fn();
    Object.defineProperty(v,"cancelVideoFrameCallback",{value:cancel});
    await vi.advanceTimersByTimeAsync(10);
    v.dispatchEvent(new Event("playing"));
    frames[0]();
    const hidden = vi.spyOn(document,"hidden","get").mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(12_000);
    hidden.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(ticket).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(3);
    frames[1](); // a late callback from the original request is insufficient
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ticket).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledWith(2);
    v.dispatchEvent(new Event("playing"));
    frames[2](); // late response to the cancelled probe
    await vi.advanceTimersByTimeAsync(10_100);
    expect(seen).toEqual([{type:"playing",source:"channel",traceId},{type:"failed",reason:"no_signal",source:"channel"}]);
    t.stop();
  });
  it("reports recovery only on a new presentation after the replacement starts", async () => {
    const frames: Array<() => void> = [];
    const { t, seen } = setup(async () => ({url:"/stream", kind:"TV" as const}));
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
    t.tune("channel");
    const v = document.querySelector("video")!;
    Object.defineProperties(v, {
      paused: {get: () => false},
      requestVideoFrameCallback: {value:(cb:()=>void) => frames.push(cb)},
    });
    await vi.advanceTimersByTimeAsync(10);
    v.dispatchEvent(new Event("playing"));
    frames[0]();
    v.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(120);
    v.dispatchEvent(new Event("playing"));
    frames[1](); // old probe
    frames[2](); // first frame confirms startup
    expect(seen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(80);
    frames[3](); frames[3]();
    expect(seen).toEqual([{type:"playing",source:"channel"}, {type:"recovered",source:"channel",evidence:"frame",elapsedMs:200}]);
    t.stop();
  });
  it.each([true,false])("distinguishes radio decoder progress from clock-only recovery (counter %s)", async counter => {
    const {t,seen} = setup(async () => ({url:"/radio", kind:"RADIO" as const}));
    t.tune("radio");
    const v = document.querySelector("video")!;
    let bytes = 500;
    Object.defineProperties(v, {
      currentTime: {get: () => Date.now()/1000}, paused: {get: () => false},
      webkitAudioDecodedByteCount: {get: () => counter ? bytes : undefined}
    });
    await vi.advanceTimersByTimeAsync(10);
    v.dispatchEvent(new Event("playing"));
    v.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(20);
    v.dispatchEvent(new Event("playing"));
    await vi.advanceTimersByTimeAsync(1000);
    if (counter) expect(seen).toHaveLength(1);
    bytes++;
    await vi.advanceTimersByTimeAsync(2000);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatchObject({type:"recovered",evidence:counter?"audio":"clock"});
    t.stop();
  });
  it("gives a dropped callback a second chance before replacing the stream", async () => {
    const callbacks: Array<() => void> = [];
    const ticket = vi.fn().mockResolvedValue({url:"/one",kind:"TV"});
    const {t,seen}=setup(ticket);
    t.tune("channel");
    const v=document.querySelector("video")!;
    Object.defineProperty(v,"currentTime",{get:()=>Date.now()/1000});
    Object.defineProperty(v,"requestVideoFrameCallback",{value:(cb:()=>void)=>callbacks.push(cb)});
    await vi.advanceTimersByTimeAsync(10);
    v.dispatchEvent(new Event("playing"));
    callbacks[0]();
    await vi.advanceTimersByTimeAsync(3000);
    callbacks[2]();
    await vi.advanceTimersByTimeAsync(3000);
    expect(ticket).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(1);
    t.stop();
  });

  it("refreshes a silent TV startup once and preserves its receipt", async () => {
    const fetchTicket = vi.fn(async () => ({url:"http://b/live/x/index.m3u8",traceId:"receipt",recovery:true}));
    const { t, seen } = setup(fetchTicket);
    t.tune("live");
    await vi.advanceTimersByTimeAsync(5500);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([]);
    document.querySelector("video")!.dispatchEvent(new Event("playing"));
    expect(seen).toEqual([{type:"playing", source:"live", traceId:"receipt", retried:true}]);
    t.stop();
  });

  it("keeps the first picture when the decoder starts during a speculative refresh", async () => {
    let reject!: (error: Error) => void;
    const ticket = {url:"http://b/live/x/index.m3u8",traceId:"receipt",recovery:true};
    const fetchTicket = vi.fn().mockResolvedValueOnce(ticket).mockImplementationOnce(() =>
      new Promise((_, fail) => { reject = fail; }));
    const { t, seen } = setup(fetchTicket);
    t.tune("live");
    await vi.advanceTimersByTimeAsync(5500);
    document.querySelector("video")!.dispatchEvent(new Event("playing"));
    reject(new Error("refresh lost"));
    await vi.advanceTimersByTimeAsync(50);
    expect(seen).toEqual([{type:"playing", source:"live", traceId:"receipt"}]);
    t.stop();
  });

  it("returns each playback receipt only on the corresponding first terminal event", async () => {
    const { t, seen } = setup(async id => ({url:"http://b/live/x/index.m3u8",traceId:id+"-receipt"}));
    t.tune("old");
    t.tune("current");
    await vi.advanceTimersByTimeAsync(0);
    document.querySelector("video")!.dispatchEvent(new Event("playing"));
    expect(seen).toEqual([{type:"playing",source:"current",traceId:"current-receipt"}]);
    t.tune("failed");
    await vi.advanceTimersByTimeAsync(10_001);
    expect(seen.at(-1)).toMatchObject({type:"failed",source:"failed",traceId:"failed-receipt"});
    t.stop();
  });

  it("plays the ticket URL and emits playing with the channel id", async () => {
    const { t, seen } = setup(async () => "http://b/live/x/index.m3u8");
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(0);
    const v = document.querySelector<HTMLVideoElement>("video.iptv-video")!;
    expect(v.src).toBe("http://b/live/x/index.m3u8");
    v.dispatchEvent(new Event("playing"));
    v.dispatchEvent(new Event("playing"));
    expect(seen).toEqual([{ type: "playing", source: "c1" }]);
    t.stop();
    expect(document.querySelector("video")).toBeNull();
  });

  it("changes the language on the same channel, once, and remembers it", async () => {
    sessionStorage.clear();
    const sounds = [{ id: "eng", name: "English" }, { id: "fra", name: "Français" }, { id: "deu", name: "Deutsch" }];
    const fetchTicket = vi.fn(async () => { const sound = sessionStorage.getItem("live.sound") ?? "eng"; return { url: `http://b/live/${sound}/index.m3u8`, sounds, sound }; });
    const { t, seen } = setup(fetchTicket);
    t.tune("c1");
    expect(t.sound!.read()).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    const v = document.querySelector<HTMLVideoElement>("video")!;
    v.dispatchEvent(new Event("playing"));
    t.sound!.choose("nope");
    t.sound!.choose("fra");
    expect(t.sound!.read()!.now).toBe("fra");
    await vi.advanceTimersByTimeAsync(300);
    t.sound!.choose("deu");
    await vi.advanceTimersByTimeAsync(700);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    expect(document.querySelector("video")).toBe(v);
    expect(v.src).toBe("http://b/live/deu/index.m3u8");
    v.dispatchEvent(new Event("playing"));
    expect(seen).toEqual([{ type: "playing", source: "c1" }]);
    t.tune("c2");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sound!.read()!.now).toBe("deu");
    t.stop();
    sessionStorage.clear();
  });

  it("no progress for 10 s is no_signal", async () => {
    const { t, seen } = setup(async () => "http://b/live/x/index.m3u8");
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(10_001);
    expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "c1" }]);
  });

  it.each([true, false])("handles tentative native HLS support when MediaSource playback works=%s", async supported => {
    const { t } = setup(async () => "http://b/live/x/index.m3u8");
    const load = vi.fn();
    const attach = vi.fn();
    const destroy = vi.fn();
    const stopLoad = vi.fn();
    vi.stubGlobal("MediaSource", class {});
    vi.doMock("hls.js", () => ({ default: class {
      static isSupported = () => supported;
      static Events = { ERROR: "error", FRAG_BUFFERED: "buffered" };
      loadSource = load;
      attachMedia = attach;
      destroy = destroy;
      stopLoad = stopLoad;
      on(event: string, fn: (...args: unknown[]) => void) {
        if (event === "buffered") fn(event, { frag: { type: "main", relurl: "seg4.ts" } });
      }
    } }));
    try {
      t.tune("c1");
      await vi.advanceTimersByTimeAsync(0);
      const v = document.querySelector<HTMLVideoElement>("video")!;
      // The player acts a few steps after its hls.js import settles, so wait for the result, not the import.
      if (supported) {
        await vi.waitFor(() => expect(load).toHaveBeenCalledWith("http://b/live/x/index.m3u8"));
        expect(attach).toHaveBeenCalledWith(v);
        expect(v.getAttribute("src")).toBeNull();
        v.dispatchEvent(new Event("playing"));
        let segment = 4;
        vi.stubGlobal("fetch", vi.fn(async () => new Response(`#EXTM3U\nseg${segment}.ts\r\n`)));
        v.dispatchEvent(new Event("error"));
        await vi.advanceTimersByTimeAsync(2000);
        expect(stopLoad).toHaveBeenCalledOnce();
        expect(load).toHaveBeenCalledOnce(); // no replay of the stale segment
        segment++;
        await vi.advanceTimersByTimeAsync(1000);
        await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
      } else {
        await vi.waitFor(() => expect(v.src).toBe("http://b/live/x/index.m3u8"));
        expect(load).not.toHaveBeenCalled();
      }
      t.stop();
      expect(destroy).toHaveBeenCalledTimes(supported ? 2 : 0);
    } finally {
      vi.doUnmock("hls.js");
    }
  });

  it("waits for a backup feed to start after a silent primary", async () => {
    const { t, seen } = setup(async () => ({ url: "/live/x/index.m3u8", hasFallback: true }));
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async () => ++reads <= 18
      ? new Response(null, { status: 503, headers: { "Retry-After": "1" } })
      : new Response("#EXTM3U")));
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(18_500);
    const v = document.querySelector<HTMLVideoElement>("video")!;
    expect(v.src).toContain("/live/x/index.m3u8");
    v.dispatchEvent(new Event("playing"));
    expect(seen).toEqual([{ type: "playing", source: "c1" }]);
    t.stop();
  });

  it("bounds dual-source waits and stops polling after the deadline", async () => {
    const { t, seen } = setup(async () => ({ url: "/live/x/index.m3u8", hasFallback: true }));
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(32_001);
    expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "c1" }]);
    const reads = fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledTimes(reads);
  });

  it("a converted channel gets 20 s to start", async () => {
    const { t, seen } = setup((async () => ({ url: "http://b/live/x/index.m3u8", converted: true })) as never);
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_001);
    expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "c1" }]);
  });

  it("a plain string ticket still uses 10 s", async () => {
    const { t, seen } = setup(async () => "http://b/live/x/index.m3u8");
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(9_000);
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(seen).toHaveLength(1);
  });

  it("a watch 503 is tune_failed and keeps the message", async () => {
    const { t, seen } = setup(post503("This channel is busy right now. Try another channel."));
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([{ type: "failed", reason: "tune_failed", source: "c1" }]);
    expect(t.lastMessage).toBe("This channel is busy right now. Try another channel.");
  });

  it("a video error (expired ticket) refreshes the ticket once, then gives up", async () => {
    const fetchTicket = vi.fn(async () => "http://b/live/x/index.m3u8");
    const { t, seen } = setup(fetchTicket);
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(0);
    const v = document.querySelector("video")!;
    v.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    v.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "c1" }]);
  });

  const answers = (...codes: number[]) => {
    const f = vi.fn(async () => { const c = codes.length > 1 ? codes.shift()! : codes[0]; return new Response("", { status: c, headers: c === 503 ? { "Retry-After": "1" } : {} }); });
    vi.stubGlobal("fetch", f);
    return f;
  };

  it("waits out a cold channel (503, 503, 200) before setting src", async () => {
    const { t, seen } = setup(async () => "http://b/live/x/index.m3u8");
    const f = answers(503, 503, 200);
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector("video")!.getAttribute("src")).toBeNull();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f).toHaveBeenCalledTimes(3);
    expect(document.querySelector("video")!.src).toBe("http://b/live/x/index.m3u8");
    expect(seen).toEqual([]);
  });

  it("a 403 playlist uses exactly one ticket refresh", async () => {
    const fetchTicket = vi.fn(async () => "http://b/live/x/index.m3u8");
    const { t, seen } = setup(fetchTicket);
    answers(403, 200);
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchTicket).toHaveBeenCalledTimes(2);
    expect(document.querySelector("video")!.src).toBe("http://b/live/x/index.m3u8");
    expect(seen).toEqual([]);
  });

  it("stop() during polling never sets src", async () => {
    const { t } = setup(async () => "http://b/live/x/index.m3u8");
    answers(503);
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(0);
    const v = document.querySelector("video")!;
    t.stop();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(v.getAttribute("src")).toBeNull();
  });

  it("503 for 10 s is no_signal", async () => {
    const { t, seen } = setup(async () => "http://b/live/x/index.m3u8");
    const f = answers(503);
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(10_001);
    expect(seen).toEqual([{ type: "failed", reason: "no_signal", source: "c1" }]);
    const n = f.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(f.mock.calls.length).toBe(n);
  });

  describe("after playing", () => {
    const urls = (...list: string[]) => vi.fn(async () => (list.length > 1 ? list.shift()! : list[0]));
    /** Starts c1 and lets it play; `moving` makes currentTime advance with the clock. */
    const playing = async (fetchTicket: (id: string) => Promise<string>, moving = false, controls = false) => {
      const s = setup(fetchTicket, controls);
      s.t.tune("c1");
      await vi.advanceTimersByTimeAsync(0);
      const v = document.querySelector<HTMLVideoElement>("video")!;
      Object.defineProperty(v, "paused", { configurable: true, get: () => false });
      let frozen = 5;
      Object.defineProperty(v, "currentTime", { get: () => (moving ? Date.now() / 1000 : frozen) });
      v.dispatchEvent(new Event("playing"));
      return { ...s, v, freeze: () => { moving = false; frozen = 7; } };
    };

    it.each([[true, 20_000], [false, 10_000]])("recovery deadline when converted=%s is %i ms", async (converted, ms) => {
      const ticket = (async () => (converted ? { url: "http://b/live/x/index.m3u8", converted } : "http://b/live/x/index.m3u8")) as never;
      const { v, seen } = await playing(ticket, true);
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(ms - 1_000);
      expect(seen.map((e) => (e as { type: string }).type)).toEqual(["playing"]);
      await vi.advanceTimersByTimeAsync(1_001);
      expect(seen.map((e) => (e as { type: string }).type)).toEqual(["playing", "failed"]);
    });

    it("an error (403 after a backend restart) gets one new ticket and resumes, with no failed event", async () => {
      const fetchTicket = urls("http://b/live/x/index.m3u8", "http://b/live/y/index.m3u8");
      const { v, seen } = await playing(fetchTicket);
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchTicket).toHaveBeenCalledTimes(2);
      expect(v.src).toBe("http://b/live/y/index.m3u8");
      v.dispatchEvent(new Event("playing"));
      expect(seen).toEqual([{ type: "playing", source: "c1" }]);
    });

    it("renews a watch ticket after a cold appliance switch", async () => {
      let online = true;
      const fetchTicket = vi.fn(async () => {
        if (!online) throw new TypeError("offline");
        return "http://b/live/" + Date.now() + "/index.m3u8";
      });
      const { v, seen } = await playing(fetchTicket);
      const old = v.src;
      online = false;
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(600000);
      expect(document.querySelector(".iptv-reconnecting")).toBeTruthy();
      expect(fetchTicket.mock.calls.length).toBeLessThan(50);
      online = true;
      await vi.advanceTimersToNextTimerAsync();
      expect(v.src).not.toBe(old);
      v.dispatchEvent(new Event("playing"));
      expect(document.querySelector(".iptv-reconnecting")).toBeNull();
      expect(seen).toEqual([{ type: "playing", source: "c1" }]);
    });

    it("waits for a warming HLS worker after loss of a playing stream", async () => {
      const fetchTicket = vi.fn(async () => "http://b/live/old/index.m3u8");
      const { t, v, seen } = await playing(fetchTicket);
      fetchTicket.mockRejectedValueOnce(new TypeError("offline"))
        .mockRejectedValueOnce(Object.assign(new Error("warming"), { status: 503 }))
        .mockResolvedValue("http://b/live/new/index.m3u8");
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(5000);
      expect(v.src).toBe("http://b/live/new/index.m3u8");
      v.dispatchEvent(new Event("playing"));
      expect(seen).toEqual([{ type: "playing", source: "c1" }]);
      t.stop();
    });

    it("stops reconnecting after access denial, guest exit or the outage budget", async () => {
      for (const action of ["stop", "timeout", "deny"]) {
        const fetchTicket = vi.fn(async () => "http://b/live/x/index.m3u8");
        const { t, v, seen } = await playing(fetchTicket);
        fetchTicket.mockRejectedValue(Object.assign(new Error("offline"), { status: action==="deny"?403:502 }));
        v.dispatchEvent(new Event("error"));
        await vi.advanceTimersByTimeAsync(1);
        if (action === "stop") t.stop();
        await vi.advanceTimersByTimeAsync(1201000);
        expect(document.querySelector(".iptv-reconnecting")).toBeNull();
        if (action !== "timeout") expect(fetchTicket).toHaveBeenCalledTimes(2);
        expect(seen.length).toBe(action === "stop"?1:2);
        t.stop();
      }
    });

    it("a second failure before the stream has played for a while emits failed", async () => {
      const fetchTicket = urls("http://b/live/x/index.m3u8");
      const { v, seen } = await playing(fetchTicket);
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      v.dispatchEvent(new Event("playing"));
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchTicket).toHaveBeenCalledTimes(2);
      expect(seen).toEqual([{ type: "playing", source: "c1" }, { type: "failed", reason: "no_signal", source: "c1" }]);
    });

    it("a recovery whose playlist never comes back emits failed", async () => {
      const { v, seen } = await playing(urls("http://b/live/x/index.m3u8"));
      answers(404);
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      expect(seen).toEqual([{ type: "playing", source: "c1" }, { type: "failed", reason: "no_signal", source: "c1" }]);
    });

    it("the budget comes back after a minute of playing, so a TV survives many ticket expiries", async () => {
      const fetchTicket = urls("http://b/live/x/index.m3u8");
      const { v, seen } = await playing(fetchTicket, true);
      for (let i = 0; i < 3; i++) {
        v.dispatchEvent(new Event("error"));
        await vi.advanceTimersByTimeAsync(0);
        v.dispatchEvent(new Event("playing"));
        await vi.advanceTimersByTimeAsync(61_000);
      }
      expect(fetchTicket).toHaveBeenCalledTimes(4);
      expect(seen).toEqual([{ type: "playing", source: "c1" }]);
    });

    it("detects a stuck picture despite a moving audio clock and bounds recovery", async () => {
      const fetchTicket = urls("http://b/live/x/index.m3u8");
      const { v, seen } = await playing(fetchTicket, true);
      Object.defineProperty(v, "videoWidth", { value: 1280 });
      Object.defineProperty(v, "getVideoPlaybackQuality", { value: () => ({ totalVideoFrames: 63, droppedVideoFrames: 2 }) });
      await vi.advanceTimersByTimeAsync(11000);
      expect(fetchTicket).toHaveBeenCalledTimes(2);
      v.dispatchEvent(new Event("playing"));
      await vi.advanceTimersByTimeAsync(11000);
      expect(fetchTicket).toHaveBeenCalledTimes(2);
      expect(seen).toEqual([{ type: "playing", source: "c1" }, { type: "failed", reason: "no_signal", source: "c1" }]);
    });

    it("ignores paused, hidden and seeking media and does not earn retries during a pause", async () => {
      const fetchTicket = urls("http://b/live/x/index.m3u8");
      const { v, seen } = await playing(fetchTicket, false, true);
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      await vi.advanceTimersByTimeAsync(12000);
      hidden.mockReturnValue(false);
      Object.defineProperty(v, "seeking", { configurable: true, value: true });
      await vi.advanceTimersByTimeAsync(12000);
      Object.defineProperty(v, "seeking", { value: false });
      expect(fetchTicket).toHaveBeenCalledTimes(1);
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      v.dispatchEvent(new Event("playing"));
      Object.defineProperty(v, "paused", { get: () => true });
      await vi.advanceTimersByTimeAsync(70000);
      v.dispatchEvent(new Event("error"));
      expect(fetchTicket).toHaveBeenCalledTimes(2);
      expect(seen).toHaveLength(2);
    });

    it("no progress for 10 s while playing triggers a recovery", async () => {
      const fetchTicket = urls("http://b/live/x/index.m3u8");
      const { freeze } = await playing(fetchTicket, true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetchTicket).toHaveBeenCalledTimes(1);
      freeze();
      await vi.advanceTimersByTimeAsync(11_000);
      expect(fetchTicket).toHaveBeenCalledTimes(2);
    });

    it("a TV with no controls resumes after a recovery even if the browser reported paused", async () => {
      const { v } = await playing(urls("http://b/live/x/index.m3u8", "http://b/live/y/index.m3u8"));
      Object.defineProperty(v, "paused", { configurable: true, get: () => true });
      const play = HTMLVideoElement.prototype.play as unknown as { mockClear(): void; mock: { calls: unknown[] } };
      play.mockClear();
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      expect(play.mock.calls.length).toBe(1);
    });

    it("a guest's pause survives a recovery: the reloaded stream is not played", async () => {
      const fetchTicket = urls("http://b/live/x/index.m3u8", "http://b/live/y/index.m3u8");
      const { v, seen } = await playing(fetchTicket, false, true); // a phone: the guest has controls
      Object.defineProperty(v, "paused", { configurable: true, get: () => true });
      const play = HTMLVideoElement.prototype.play as unknown as { mockClear(): void; mock: { calls: unknown[] } };
      play.mockClear();
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      expect(v.src).toBe("http://b/live/y/index.m3u8");
      expect(play.mock.calls.length).toBe(0);
      await vi.advanceTimersByTimeAsync(11_000); // still paused: no recovery deadline failure
      expect(seen).toEqual([{ type: "playing", source: "c1" }]);
    });

    it("a late playing event from the stream being replaced does not clear the recovery deadline", async () => {
      const { v, seen } = await playing(urls("http://b/live/x/index.m3u8"), true);
      answers(503);
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      v.dispatchEvent(new Event("playing")); // old stream
      await vi.advanceTimersByTimeAsync(10_500);
      expect(seen).toEqual([{ type: "playing", source: "c1" }, { type: "failed", reason: "no_signal", source: "c1" }]);
    });

    it("stop() during a recovery sets no src", async () => {
      const { t, v } = await playing(urls("http://b/live/x/index.m3u8", "http://b/live/y/index.m3u8"));
      answers(503);
      v.dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      t.stop();
      answers(200);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(v.src).toBe("http://b/live/x/index.m3u8");
    });
  });

  it("a watch 403 keeps the guest message (phones)", async () => {
    const { t, seen } = setup(async () => { throw Object.assign(new Error("Sign in to the hotel Wi-Fi to watch TV."), { status: 403 }); });
    t.tune("c1");
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([{ type: "failed", reason: "tune_failed", source: "c1" }]);
    expect(t.lastMessage).toBe("Sign in to the hotel Wi-Fi to watch TV.");
  });
});
