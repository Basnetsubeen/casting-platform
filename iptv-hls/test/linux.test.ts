import { spawn, spawnSync } from "node:child_process";
import dgram from "node:dgram";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Runner } from "../src/runner.js";

const hasFfmpeg = process.platform === "linux" && spawnSync("ffmpeg", ["-version"]).status === 0;

describe.skipIf(!hasFfmpeg)("linux: real ffmpeg over loopback multicast", () => {
  it("serves an HLS playlist and TS segments within 15 s", async () => {
    // ffmpeg writes MPEG-TS to stdout; node sends it as multicast on lo so the group never leaves the host.
    const sender = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-re", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=25",
      "-f", "lavfi", "-i", "sine=frequency=440", "-c:v", "libx264", "-preset", "veryfast", "-g", "25", "-c:a", "aac", "-f", "mpegts", "pipe:1"],
    { stdio: ["ignore", "pipe", "inherit"] });
    const sock = dgram.createSocket("udp4");
    await new Promise<void>((r) => sock.bind(0, "127.0.0.1", r));
    sock.setMulticastInterface("127.0.0.1");
    sock.setMulticastLoopback(true);
    let pending = Buffer.alloc(0);
    sender.stdout.on("data", (b: Buffer) => {
      pending = Buffer.concat([pending, b]);
      while (pending.length >= 1316) { sock.send(pending.subarray(0, 1316), 5004, "239.255.42.1"); pending = pending.subarray(1316); }
    });

    const runner = new Runner({ root: mkdtempSync(path.join(os.tmpdir(), "iptv-hls-linux-")), maxChannels: 2, ifaceAddress: () => "127.0.0.1" });
    try {
      expect(runner.start("live", { kind: "TV", interfaceName: "lo", sources: [{ url: "udp://239.255.42.1:5004", audioIsAac: true }] })).toBe("started");
      const t0 = Date.now();
      while (runner.state("live") !== "ready" && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 200));
      expect(runner.state("live")).toBe("ready");
      const playlist = readFileSync(runner.file("live", "index.m3u8")!, "utf8");
      const seg = playlist.split("\n").find((l) => /^seg\d+\.ts$/.test(l));
      expect(seg).toBeDefined();
      expect(readFileSync(runner.file("live", seg!)!)[0]).toBe(0x47);
    } finally {
      await runner.stopAll();
      sender.kill("SIGKILL");
      sock.close();
    }
  }, 30_000);
});
