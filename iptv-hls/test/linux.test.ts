import { spawn, spawnSync } from "node:child_process";
import dgram from "node:dgram";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { watchArrival } from "../src/arrival.js";
import { Runner } from "../src/runner.js";
import { broadcast, teletextDescriptor, teletextPage, type Added } from "./broadcast.js";

const hasFfmpeg = (process.platform === "linux" || process.env.IPTV_LOOPBACK_TEST === "1") && spawnSync("ffmpeg", ["-version"]).status === 0;

// ffmpeg writes MPEG-TS to stdout; node sends it as multicast on lo so the group never leaves the host.
const H264 = { size: "320x240", codec: ["-c:v", "libx264", "-preset", "veryfast", "-g", "25"] };
async function sender(group: string, { size, codec } = H264, subtitles: Added[] = []) {
  const ff = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=25`,
    "-f", "lavfi", "-i", "sine=frequency=440", ...codec, "-c:a", "aac", "-f", "mpegts", "pipe:1"],
  { stdio: ["ignore", "pipe", "inherit"] });
  const sock = dgram.createSocket("udp4");
  await new Promise<void>((r) => sock.bind(0, "127.0.0.1", r));
  sock.setMulticastInterface("127.0.0.1");
  sock.setMulticastLoopback(true);
  sock.setMulticastTTL(0);
  let pending = Buffer.alloc(0);
  let stopped = false;
  (subtitles.length ? ff.stdout.pipe(broadcast(subtitles)) : ff.stdout).on("data", (b: Buffer) => {
    if (stopped) return;
    pending = Buffer.concat([pending, b]);
    while (pending.length >= 1316) { sock.send(pending.subarray(0, 1316), 5004, group); pending = pending.subarray(1316); }
  });
  return { stop: () => { if (stopped) return; stopped = true; ff.kill("SIGKILL"); sock.close(); } };
}

const waitFor = async (f: () => boolean, ms: number) => {
  const t0 = Date.now();
  while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 200));
  return f();
};

describe.skipIf(!hasFfmpeg)("real ffmpeg over loopback multicast", () => {
  it("serves HLS, fails over mid-stream when input stops, and fails when every source is silent", async () => {
    const a = await sender("239.255.42.1");
    const b = await sender("239.255.42.2");
    const runner = new Runner({ root: mkdtempSync(path.join(os.tmpdir(), "iptv-hls-linux-")), maxChannels: 2, ifaceAddress: () => "127.0.0.1" });
    const playlist = () => { const p = runner.file("live", "index.m3u8"); return p ? readFileSync(p, "utf8") : ""; };
    const segNumbers = () => playlist().split("\n").filter((l) => /^seg\d+\.ts$/.test(l)).map((l) => Number(l.slice(3, -3)));
    try {
      expect(runner.start("live", { kind: "TV", interfaceName: "lo", sources: [
        { url: "udp://239.255.42.1:5004", audioIsAac: true, video: "copy" }, { url: "udp://239.255.42.2:5004", audioIsAac: true, video: "copy" }] })).toBe("started");
      expect(await waitFor(() => runner.state("live") === "ready", 15_000)).toBe(true);
      const seg = playlist().split("\n").find((l) => /^seg\d+\.ts$/.test(l));
      expect(seg).toBeDefined();
      expect(readFileSync(runner.file("live", seg!)!)[0]).toBe(0x47);

      // Switch to B while the player can still fetch the end of A.
      const lastA = Math.max(...segNumbers());
      a.stop();
      expect(await waitFor(() => playlist().includes("#EXT-X-DISCONTINUITY\n"), 30_000)).toBe(true);
      expect(runner.status().channels[0].source).toBe("udp://239.255.42.2:5004");
      expect(Math.max(...segNumbers())).toBeGreaterThan(lastA);
      expect(segNumbers()).toContain(lastA);
      expect(runner.state("live")).toBe("ready");

      // B goes silent too: no sources left.
      b.stop();
      expect(await waitFor(() => runner.state("live") === "failed", 30_000)).toBe(true);
    } finally {
      await runner.stopAll();
      a.stop();
      b.stop();
    }
  }, 90_000);

  it.each(["TV","RADIO"] as const)("restores %s protection and survives a second worker freeze", async kind => {
    const a = await sender("239.255.42.6");
    const b = await sender("239.255.42.7");
    const workers: ReturnType<typeof spawn>[] = [];
    const runner = new Runner({
      root: mkdtempSync(path.join(os.tmpdir(), "iptv-freeze-")), maxChannels: 1, ifaceAddress: () => "127.0.0.1",
      spawn: args => {
        const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
        workers.push(child);
        return child;
      },
    });
    try {
      const sources = [6, 7].map(n => ({ url: `udp://239.255.42.${n}:5004`, audioIsAac: true, video: "copy" as const }));
      expect(runner.start("live", { kind, interfaceName: "lo", sources })).toBe("started");
      expect(await waitFor(() => runner.state("live") === "ready", 15_000)).toBe(true);
      expect(workers[0].kill("SIGSTOP")).toBe(true);
      expect(await waitFor(() => {
        const file = runner.file("live", "index.m3u8");
        return !!file && readFileSync(file, "utf8").includes("#EXT-X-DISCONTINUITY\n");
      }, 32_000)).toBe(true);
      expect(workers).toHaveLength(2);
      expect(runner.status().channels[0].source).toBe(sources[1].url);
      const last = () => readFileSync(runner.file("live", "index.m3u8")!, "utf8")
        .split("\n").filter(s => /^seg\d+\.ts$/.test(s)).at(-1)!;
      const codec = kind === "TV" ? "codec_name=h264" : "codec_name=aac";
      expect(probe(runner.file("live", last())!, kind === "TV" ? "v:0" : "a:0")).toContain(codec);
      expect(await waitFor(() => {
        runner.file("live", "index.m3u8");
        return runner.status().channels[0].protection?.standby === "ready";
      }, 18000)).toBe(true);
      expect(workers).toHaveLength(3);
      expect(workers[0].signalCode).toBeTruthy();
      const before = Number(last().slice(3,-3));
      const start = Date.now();
      expect(workers[1].kill("SIGSTOP")).toBe(true);
      expect(await waitFor(() => runner.status().channels[0].source === sources[0].url, 12000)).toBe(true);
      console.info(kind, "second failover observed in ms", Date.now()-start);
      expect(runner.status().channels[0]).toMatchObject({ state:"ready", protection:{ switches:2, restarts:1 } });
      expect(Number(last().slice(3,-3))).toBeGreaterThan(before);
      expect(probe(runner.file("live", last())!, kind === "TV" ? "v:0" : "a:0")).toContain(codec);
    } finally {
      await runner.stopAll();
      a.stop();
      b.stop();
    }
  }, 90_000);

  it.skipIf(process.platform !== "linux")("observes only the chosen multicast group when channels share a port", async () => {
    const tx = await sender("239.255.42.31");
    const absent = watchArrival("udp://239.255.42.32:5004", "127.0.0.1")!;
    const live = watchArrival("udp://239.255.42.31:5004", "127.0.0.1")!;
    try {
      expect(await waitFor(() => absent.silent(), 5000)).toBe(true);
      expect(live.silent()).toBe(false);
      const recovered = await sender("239.255.42.32");
      try { expect(await waitFor(() => !absent.silent(), 5000)).toBe(true); }
      finally { recovered.stop(); }
    } finally {
      tx.stop();
      live.close();
      absent.close();
    }
  }, 15_000);

  it("keeps two languages and serves the one that was asked for", async () => {
    const tx = await sender("239.255.42.12", { size: "320x240", codec: ["-f", "lavfi", "-i", "sine=frequency=880", "-map", "0:v", "-map", "1:a", "-map", "2:a",
      "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=fra", ...H264.codec] });
    const runner = new Runner({ root: mkdtempSync(path.join(os.tmpdir(), "iptv-sounds-")), maxChannels: 1, ifaceAddress: () => "127.0.0.1" });
    const app = buildApp(runner);
    try {
      expect(runner.start("live", { kind: "TV", interfaceName: "lo", sources: [{ url: "udp://239.255.42.12:5004", audioIsAac: true, sounds: [0x101, 0x102], video: "copy" }] })).toBe("started");
      expect(await waitFor(() => runner.state("live") === "ready", 15_000)).toBe(true);
      const seg = readFileSync(runner.file("live", "index.m3u8")!, "utf8").split("\n").find((s) => /^seg\d+\.ts$/.test(s))!;
      for (const [query, language] of [["", "eng"], ["?sound=fra", "fra"]]) {
        const { rawPayload } = await app.inject(`/channels/live/${seg}${query}`);
        const found = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_name:stream_tags=language", "-of", "json", "pipe:0"], { input: rawPayload });
        // Older versions of ffprobe also list each track under "programs".
        expect(JSON.parse(found.stdout.toString()).streams).toEqual([{ codec_name: "aac", tags: { language } }]);
      }
    } finally {
      await runner.stopAll();
      tx.stop();
    }
  }, 40_000);

  /** Says the clock of the picture once a second, so a test can tell whether the words are on time. */
  const clock = (pid: number, language: string): Added => {
    let last = -1;
    return { pid, descriptor: teletextDescriptor(language, 0x888), at(pts) {
      const s = Math.floor(pts / 90_000);
      if (s <= last) return []; // the pictures don’t arrive in the order they are shown
      last = s;
      return [teletextPage(0x888, [{ row: 22, text: `${language} ${pts}` }])];
    } };
  };
  type Words = { start: number; units: [number, number, string][] };
  const spoken = (w: Words) => w.units.map(([pid, pts, data]) => {
    const row = Buffer.from(data, "base64").subarray(46 + 6), text = Array.from(row, (b) => String.fromCharCode(Number.parseInt(b.toString(2).padStart(8, "0").split("").reverse().join(""), 2) & 0x7f)).join("");
    return { pid, pts, says: /([a-z]{3}) (\d+)/.exec(text)!.slice(1) };
  });
  const subtitle = (id: string, pid: number) => ({ id, pid, kind: "teletext" as const, page: 0x888, extra: 0 });

  it.each(["copy", "convert"] as const)("gives a guest the subtitles of each piece on time (%s), also after going back", async (video) => {
    const group = video === "copy" ? "239.255.42.13" : "239.255.42.14", tx = await sender(group, H264, [clock(0x140, "eng"), clock(0x141, "fra")]);
    const runner = new Runner({ root: mkdtempSync(path.join(os.tmpdir(), "iptv-words-")), maxChannels: 1, ifaceAddress: () => "127.0.0.1" }), app = buildApp(runner);
    runner.setRewind(5);
    const segments = () => { const t = runner.playlist("live")?.toString() ?? ""; return t.split("\n").filter((l) => /^seg\d+\.ts$/.test(l)); };
    try {
      expect(runner.start("live", { kind: "TV", interfaceName: "lo", sources: [{ url: `udp://${group}:5004`, audioIsAac: true, video, subtitles: [subtitle("eng", 0x140), subtitle("fra", 0x141)] }] })).toBe("started");
      expect(await waitFor(() => segments().length >= 4, 35_000)).toBe(true);
      const pieces = segments(), first = Number(probe(runner.file("live", pieces[1])!, "v:0", "packet=pts").match(/pts=(\d+)/)![1]);
      const got = await Promise.all(pieces.slice(0, 4).map(async (p) => (await app.inject(`/channels/live/${p.replace("ts", "json")}`)).json() as Words));
      expect(Math.abs(got[1].start - first)).toBeLessThan(45_000);
      const all = got.flatMap(spoken);
      expect(new Set(all.map((u) => `${u.pid} ${u.says[0]}`))).toEqual(new Set(["320 eng", "321 fra"]));
      // FFmpeg moves the whole programme to another clock. The words have to move with the picture.
      const moved = all.map((u) => u.pts - Number(u.says[1]));
      expect(Math.max(...moved) - Math.min(...moved)).toBeLessThan(9000);
      expect(all.filter((u) => u.pid === 320).length).toBeGreaterThan(8);
      expect((await app.inject("/channels/live/seg999.json")).statusCode).toBe(404);
    } finally {
      await runner.stopAll();
      tx.stop();
    }
  }, 60_000);

  it("keeps the words through a change of source, and the picture when the subtitles are gone", async () => {
    const a = await sender("239.255.42.15", H264, [clock(0x140, "eng")]), b = await sender("239.255.42.16", H264, [clock(0x150, "eng")]);
    const runner = new Runner({ root: mkdtempSync(path.join(os.tmpdir(), "iptv-words2-")), maxChannels: 2, ifaceAddress: () => "127.0.0.1" }), app = buildApp(runner);
    try {
      expect(runner.start("live", { kind: "TV", interfaceName: "lo", sources: [
        { url: "udp://239.255.42.15:5004", audioIsAac: true, video: "copy", subtitles: [subtitle("eng", 0x140)] }, { url: "udp://239.255.42.16:5004", audioIsAac: true, video: "copy", subtitles: [subtitle("eng", 0x150)] }] })).toBe("started");
      expect(runner.start("gone", { kind: "TV", interfaceName: "lo", sources: [{ url: "udp://239.255.42.16:5004", audioIsAac: true, video: "copy", subtitles: [subtitle("eng", 0x177)] }] })).toBe("started");
      const pids = async (id: string) => {
        const text = readFileSync(runner.file(id, "index.m3u8")!, "utf8"), found: number[] = [];
        for (const [seg] of text.matchAll(/^seg\d+/gm)) found.push(...((await app.inject(`/channels/${id}/${seg}.json`)).json() as Words).units.map((u) => u[0]));
        return new Set(found);
      };
      expect(await waitFor(() => runner.state("live") === "ready" && runner.state("gone") === "ready", 20_000)).toBe(true);
      expect(await pids("live")).toEqual(new Set([0x140]));
      expect(await pids("gone")).toEqual(new Set());
      a.stop();
      expect(await waitFor(() => runner.status().channels.find((c) => c.id === "live")?.source === "udp://239.255.42.16:5004", 20_000)).toBe(true);
      await new Promise((r) => setTimeout(r, 4000));
      expect(await pids("live")).toContain(0x150);
    } finally {
      await runner.stopAll();
      a.stop();
      b.stop();
    }
  }, 60_000);

  it("starts radio from backup when the primary has been silent since tuning", async () => {
    const tx = await sender("239.255.42.9");
    const runner = new Runner({ root: mkdtempSync(path.join(os.tmpdir(), "iptv-radio-")), maxChannels: 1, ifaceAddress: () => "127.0.0.1" });
    try {
      const sources = [8, 9].map(n => ({ url: `udp://239.255.42.${n}:5004`, audioIsAac: true, video: "copy" as const }));
      expect(runner.start("radio", { kind: "RADIO", interfaceName: "lo", sources })).toBe("started");
      expect(await waitFor(() => runner.state("radio") === "ready", 32_000)).toBe(true);
      expect(runner.status().channels[0].source).toBe(sources[1].url);
      const playlist = readFileSync(runner.file("radio", "index.m3u8")!, "utf8");
      const seg = playlist.split("\n").find(s => /^seg\d+\.ts$/.test(s))!;
      const codecs = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "default=nw=1",
        runner.file("radio", seg)!]).stdout.toString();
      expect(codecs).toContain("codec_name=aac");
      expect(codecs).not.toContain("codec_name=h264");
    } finally {
      await runner.stopAll();
      tx.stop();
    }
  }, 40_000);

  // Starts a software conversion of `input` on its own group and returns the first segment's probe plus the runner for more checks.
  async function convert(group: string, input: typeof H264, run: (ctx: { runner: Runner; segment: () => string; pid: number }) => Promise<void>) {
    const tx = await sender(group, input);
    let pid = 0;
    const runner = new Runner({ root: mkdtempSync(path.join(os.tmpdir(), "iptv-hls-conv-")), maxChannels: 1, ifaceAddress: () => "127.0.0.1",
      spawn: args => {
        const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
        pid = child.pid!;
        return child;
      },
    });
    const segment = () => {
      const p = runner.file("conv", "index.m3u8");
      const seg = (p ? readFileSync(p, "utf8") : "").split("\n").find((l) => /^seg\d+\.ts$/.test(l));
      return seg ? runner.file("conv", seg)! : "";
    };
    try {
      expect(runner.start("conv", { kind: "TV", interfaceName: "lo", sources: [{ url: `udp://${group}:5004`, audioIsAac: true, video: "convert" }] })).toBe("started");
      expect(await waitFor(() => runner.state("conv") === "ready" && segment() !== "", 15_000)).toBe(true);
      await run({ runner, segment, pid });
    } finally {
      await runner.stopAll();
      tx.stop();
    }
  }
  const probe = (file: string, stream = "v:0", entries = "stream=codec_name,height") => spawnSync("ffprobe", ["-v", "error", "-select_streams", stream, "-show_entries", entries, "-of", "default=nw=1", file]).stdout.toString();

  it("converts an interlaced MPEG-2 multicast to H.264 HLS", async () => {
    await convert("239.255.42.3", { size: "720x576", codec: ["-c:v", "mpeg2video", "-flags", "+ilme+ildct", "-vf", "setfield=tff", "-g", "25"] },
      async ({ segment }) => { const out = probe(segment()); expect(out).toContain("codec_name=h264"); expect(out).toContain("height=576"); });
  }, 40_000);

  it("converts H.265 to H.264", async () => {
    await convert("239.255.42.4", { size: "1280x720", codec: ["-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "keyint=25:log-level=error"] },
      async ({ segment }) => { const out = probe(segment()); expect(out).toContain("codec_name=h264"); expect(out).toContain("height=720"); });
  }, 40_000);

  // Numbers for sizing MemoryMax: one software conversion of 1920x1080 interlaced MPEG-2 at ~8 Mbps (the heaviest common broadcast case), after 30 s.
  it.skipIf(process.platform !== "linux")("measures the CPU and memory of one software conversion", async () => {
    await convert("239.255.42.5", { size: "1920x1080", codec: ["-c:v", "mpeg2video", "-flags", "+ilme+ildct", "-vf", "setfield=tff", "-g", "25", "-b:v", "8M", "-maxrate", "8M", "-bufsize", "4M"] }, async ({ pid }) => {
      // Sample this exact child. Slim appliances do not ship pgrep or ps.
      const hz = Number(spawnSync("getconf", ["CLK_TCK"]).stdout.toString());
      const ticks = () => {
        const fields = readFileSync("/proc/" + pid + "/stat", "utf8").split(" ");
        return Number(fields[13]) + Number(fields[14]);
      };
      const start = performance.now(), first = ticks();
      await new Promise((r) => setTimeout(r, 30_000));
      const rss = readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+) kB/)?.[1];
      const cpu = (ticks() - first) * 100000 / (hz * (performance.now() - start));
      expect(cpu).toBeGreaterThan(0);
      console.log(`MEASURED one software conversion (MPEG-2 1080i): VmRSS=${Math.round(Number(rss) / 1024)} MB, %cpu=${cpu}`);
      expect(Number(rss)).toBeGreaterThan(0);
    });
  }, 70_000);
});
