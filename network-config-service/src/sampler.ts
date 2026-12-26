import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { PortConfig } from "./types.js";

/** `from` is the line's own address now, and `via` its router. A PPPoE line has no router. */
export type Link = PortConfig & Required<Pick<PortConfig, "uplink">> & { from: string; via: string | null };
export type Sample = number | null | "down";
export type Probe = (ports: Link[]) => Promise<Sample[]>;

// Gateway serializes sampling with plan changes. Keep just one round in flight
// and discard the whole round on IPC failure, including any late responses.
export class Sampler {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: { reply: (line: string) => void; reject: (error: Error) => void };

  close() {
    const child = this.child;
    this.child = undefined;
    child?.kill("SIGKILL");
    this.pending?.reject(Error("WAN sampler unavailable"));
    this.pending = undefined;
  }

  private start() {
    const file = fileURLToPath(new URL("./probe.py", import.meta.url));
    const child = spawn("/usr/bin/python3", ["-I", file]);
    this.child = child;
    child.stderr.resume();
    const stop = () => {
      if (child === this.child) this.close();
    };
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.once("close", stop);
    createInterface({ input: child.stdout })
      .on("line", (line) => {
        if (child !== this.child) return;
        if (!this.pending) return stop();
        this.pending.reply(line);
      })
      .on("error", stop);
    return child;
  }

  sample: Probe = async (ports) => {
    if (this.pending) throw Error("Concurrent WAN sampling");
    const child = this.child ?? this.start();
    const request = ports.map(({ interfaceName, from, uplink }) => [
      interfaceName,
      from,
      uplink.target,
      uplink.port,
    ]);
    const watchdog = setTimeout(() => this.close(), 5000);
    try {
      const line = await new Promise<string>((reply, reject) => {
        this.pending = { reply, reject };
        child.stdin.write(JSON.stringify(request) + "\n");
      });
      const data = JSON.parse(line);
      if (
        !Array.isArray(data) ||
        data.length !== ports.length ||
        !data.every((v) => v === "down" || v === null || (Number.isSafeInteger(v) && v >= 0))
      )
        throw Error("Invalid WAN measurements");
      return data;
    } catch (error) {
      if (this.child === child) this.close();
      throw error;
    } finally {
      clearTimeout(watchdog);
      this.pending = undefined;
    }
  };
}
