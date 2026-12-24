import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { beforeEach, expect, it } from "vitest";
import { config } from "../src/config.js";
import { Engine, RETURN_MS, TAKE_OVER_MS } from "../src/engine.js";

// Stands in for one engine process: tests feed it output and read what it was told.
class Fake extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); exitCode: number | null = null; signalCode = null;
  pids = ""; reloads = 0;
  constructor(readonly args: string[]) { super(); }
  kill() { this.exitCode = 0; queueMicrotask(() => this.emit("exit", 0)); return true; }
  say(...lines: string[]) { this.stdout.write(lines.join("\n") + "\n"); }
  good(sid: number, pid = 256) {
    this.say('<STATUS type="lock" status="1"/>', '<STATUS type="bitrate" status="1" value="4000000" />',
      `<PAT tsid="1" version="0" current_next="1"><PROGRAM number="${sid}" pid="4096"/></PAT>`, `<PMT program="${sid}" version="0" current_next="1" pcrpid="${pid}"><ES pid="${pid}" streamtype="0x1b" streamtype_txt="x"></ES></PMT>`);
    this.pids = [0, pid, 4096].map((p) => `<PID pid="${p}" packn="9" ccerr="0" tserr="0" scramble="0" Bps="1000" seen="20000" />`).join("");
  }
}
let now: number, dir: string, made: Fake[], tuner: boolean, engine: Engine;
const conf = (id: string) => readFileSync(path.join(dir, id + ".conf"), "utf8");
const settle = () => new Promise((r) => setTimeout(r, 5));
const step = async (ms: number) => { now += ms; await engine.tick(); await settle(); };
const make = (over = {}) => config.parse({
  revision: "r1", output: { interfaceName: "tv0" },
  inputs: [{ id: "a", name: "Roof", enabled: true, source: { type: "ip", address: "239.1.1.1", port: 1 } }, { id: "b", name: "Line", enabled: true, source: { type: "tuner", adapter: 0, tuning: { system: "DVBT", frequency: 506_000 } } }],
  services: [{ id: "one", name: "One", inputId: "a", sid: 1, address: "239.255.32.1", port: 5000, backup: { inputId: "b", sid: 9 } }], ...over,
});
beforeEach(() => {
  now = 1_000_000; made = []; tuner = true; dir = mkdtempSync(path.join(os.tmpdir(), "headend-"));
  engine = new Engine({
    dir, now: () => now, hasTuner: () => tuner, address: (n) => (n === "tv0" ? "10.0.0.1" : null),
    spawn: (args) => { const f = new Fake(args); made.push(f); return f as unknown as ChildProcess; },
    ask: async (socket, command) => {
      const f = made.filter((x) => x.args.includes(socket)).at(-1)!;
      if (command === "reload") f.reloads++;
      return command === "get_pids" ? f.pids : null;
    },
  });
});

it("moves a channel to its backup on the same address, then back once the first source is steady", async () => {
  await engine.apply(make());
  made[0].good(1); made[1].good(9, 300); await step(2_000);
  expect(engine.status().services[0]).toMatchObject({ on: "main", state: "ok", bitrate: 8000 });
  made[0].say('<STATUS type="lock" status="0"/>'); await settle();
  await step(1_000); expect(engine.status().services[0].on).toBe("main");
  await step(TAKE_OVER_MS);
  expect(engine.status().services[0]).toMatchObject({ on: "backup", state: "ok", moves: 1 });
  expect(conf("a")).toBe(""); expect(conf("b")).toBe("239.255.32.1:5000@10.0.0.1/udp/tsid=1/srvname=One/newsid=1\t1\t9\n");
  expect(made[0].reloads + made[1].reloads).toBe(2); expect(made).toHaveLength(2);
  made[0].say('<STATUS type="lock" status="1"/>'); await settle();
  await step(2_000); await step(RETURN_MS - 5_000); expect(engine.status().services[0].on).toBe("backup");
  await step(6_000); expect(engine.status().services[0].on).toBe("main");
});

it("stays put when the backup is no better", async () => {
  await engine.apply(make()); made[1].say('<STATUS type="lock" status="0"/>');
  await step(60_000); await step(60_000);
  expect(engine.status().services[0]).toMatchObject({ on: "main", state: "no-signal" });
});

it("stops going back after a poor signal has moved a channel too often", async () => {
  await engine.apply(make()); made[0].good(1); made[1].good(9, 300); await step(2_000);
  for (let i = 0; i < 8; i++) {
    made[0].say('<STATUS type="lock" status="0"/>'); await settle(); await step(2_000); await step(TAKE_OVER_MS);
    made[0].say('<STATUS type="lock" status="1"/>'); await settle(); await step(2_000); await step(RETURN_MS);
  }
  expect(engine.status().services[0]).toMatchObject({ on: "backup", state: "ok" });
  expect(engine.status().services[0].moves).toBeLessThan(8);
});

it("adds a channel without restarting an input, and restarts it when the tuning changes", async () => {
  const c = make(); await engine.apply(c);
  await engine.apply({ ...c, services: [...c.services, { ...c.services[0], id: "two", address: "239.255.32.2", backup: null }] });
  expect(made).toHaveLength(2); expect(made[0].reloads).toBe(1); expect(conf("a").trim().split("\n")).toHaveLength(2);
  const moved = structuredClone(c); if (moved.inputs[1].source.type === "tuner") moved.inputs[1].source.tuning.frequency = 514_000;
  await engine.apply(moved); expect(made).toHaveLength(3); expect(made[2].args).toContain("514000000");
});

it("retries a crashed engine more and more slowly and reports a missing tuner", async () => {
  await engine.apply(make({ services: [] }));
  made[0].kill(); await settle();
  expect(engine.status().inputs[0].state).toBe("failed");
  await step(1_000); expect(made).toHaveLength(2); await step(1_500); expect(made).toHaveLength(3);
  made[2].kill(); await settle(); await step(3_000); expect(made).toHaveLength(3); await step(3_000); expect(made).toHaveLength(4);
  tuner = false; made[1].kill(); await settle(); await step(60_000);
  expect(engine.status().inputs[1].state).toBe("no-tuner");
  tuner = true; await step(60_000); expect(engine.status().inputs[1].state).toBe("starting");
});

it("counts stream errors over the last minute and says when nothing is being sent", async () => {
  await engine.apply(make({ output: { interfaceName: "gone" } })); made[0].good(1); await step(2_000);
  expect(conf("a")).toBe(""); expect(engine.status().sending).toBe(false);
  made[0].pids = made[0].pids.replace('pid="256" packn="9" ccerr="0"', 'pid="256" packn="9" ccerr="4"'); await step(2_000);
  expect(engine.status().inputs[0].checks.find((c) => c.id === "continuity")).toEqual({ id: "continuity", ok: false, count: 4 });
  await step(70_000); expect(engine.status().inputs[0].checks.every((c) => c.ok)).toBe(true);
});

it("reports a paid channel without its card as scrambled", async () => {
  await engine.apply(make({ services: [{ id: "one", name: "One", inputId: "a", sid: 1, address: "239.255.32.1", port: 5000 }] })); made[0].good(1);
  made[0].say('<PMT program="1" version="1" current_next="1" pcrpid="256"><DESC id="0x09" length="4" value="x"><CA_DESC sysid="0x500" pid="700"/></DESC><ES pid="256" streamtype="0x1b" streamtype_txt="x"></ES></PMT>');
  made[0].pids = made[0].pids.replaceAll('scramble="0"', 'scramble="9"'); await settle(); await step(2_000);
  expect(engine.status().services[0].state).toBe("scrambled");
});

it("doesn't call a channel healthy before its packets have been counted", async () => {
  await engine.apply(make()); made[0].good(1); made[0].pids = ""; await settle();
  expect(engine.status().services[0].state).toBe("no-signal");
});
