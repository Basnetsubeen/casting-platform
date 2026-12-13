import { spawn, spawnSync } from "node:child_process";
import dgram from "node:dgram";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Runner } from "../src/runner.js";

const hasFfmpeg = process.platform === "linux" && spawnSync("ffmpeg", ["-version"]).status === 0;

// ffmpeg writes MPEG-TS to stdout; node sends it as multicast on lo so the group never leaves the host.
async function sender(group: string) {
  const ff = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25",
    "-f", "lavfi", "-i", "sine=frequency=440", "-c:v", "libx264", "-preset", "veryfast", "-g", "25", "-c:a", "aac", "-f", "mpegts", "pipe:1"],
  { stdio: ["ignore", "pipe", "inherit"] });
  const sock = dgram.createSocket("udp4");
  await new Promise<void>((r) => sock.bind(0, "127.0.0.1", r));
  sock.setMulticastInterface("127.0.0.1");
  sock.setMulticastLoopback(true);
  let pending = Buffer.alloc(0);
  let stopped = false;
  ff.stdout.on("data", (b: Buffer) => {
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

describe.skipIf(!hasFfmpeg)("linux: real ffmpeg over loopback multicast", () => {
  it("serves HLS, fails over mid-stream when input stops, and fails when every source is silent", async () => {
    const a = await sender("239.255.42.1");
    const b = await sender("239.255.42.2");
    const runner = new Runner({ root: mkdtempSync(path.join(os.tmpdir(), "iptv-hls-linux-")), maxChannels: 2, ifaceAddress: () => "127.0.0.1" });
    const playlist = () => { const p = runner.file("live", "index.m3u8"); return p ? readFileSync(p, "utf8") : ""; };
    const segNumbers = () => playlist().split("\n").filter((l) => /^seg\d+\.ts$/.test(l)).map((l) => Number(l.slice(3, -3)));
    try {
      expect(runner.start("live", { kind: "TV", interfaceName: "lo", sources: [
        { url: "udp://239.255.42.1:5004", audioIsAac: true }, { url: "udp://239.255.42.2:5004", audioIsAac: true }] })).toBe("started");
      expect(await waitFor(() => runner.state("live") === "ready", 15_000)).toBe(true);
      const seg = playlist().split("\n").find((l) => /^seg\d+\.ts$/.test(l));
      expect(seg).toBeDefined();
      expect(readFileSync(runner.file("live", seg!)!)[0]).toBe(0x47);

      // Input A goes silent: ffmpeg's udp timeout ends it, and the runner continues on B without restarting at seg0.
      const lastA = Math.max(...segNumbers());
      a.stop();
      expect(await waitFor(() => playlist().includes("#EXT-X-DISCONTINUITY"), 30_000)).toBe(true);
      expect(runner.status().channels[0].source).toBe("udp://239.255.42.2:5004");
      expect(Math.min(...segNumbers())).toBeGreaterThan(lastA);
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
});
