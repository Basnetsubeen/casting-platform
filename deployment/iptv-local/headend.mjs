// Development only. The real headend service and receiver program, with two pretend tuners and made-up broadcasts.
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { buildApp } from "./headend/dist/app.js";
import { ctl } from "./headend/dist/ctl.js";
import { config, EMPTY } from "./headend/dist/config.js";
import { keep, kept } from "./headend/dist/kept.js";
import { Engine } from "./headend/dist/engine.js";

const DIR = "/tmp/headend", font = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
// Frequencies in kHz. Tuning a pretend tuner to one of these receives its broadcast.
const broadcasts = [
  { address: "239.2.0.1", systems: ["DVBT", "DVBT2"], frequency: 578_000, networkId: 100, name: "Hill transmitter", first: 101, services: ["Harbour One", "Harbour Two", "Harbour News"], strength: 71 },
  { address: "239.2.0.2", systems: ["DVBT", "DVBT2"], frequency: 602_000, networkId: 100, name: "Hill transmitter", first: 201, services: ["Coast Sport", "Coast Kids"], strength: 63 },
  { address: "239.2.0.3", systems: ["DVBS", "DVBS2"], frequency: 11_778_000, networkId: 200, name: "Orbit satellite", first: 101, services: ["Harbour One", "Orbit Movies"], strength: 82 },
];
const run = (args) => new Promise((done, fail) => execFile("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args], (e) => (e ? fail(e) : done())));

/** Copying a recording forgets which picture and sound belong together, so both steps say it. */
const layout = (b, i) => [...b.services.flatMap((n, k) => ["-program", `title=${n}:program_num=${b.first + k}:st=${k * 2}:st=${k * 2 + 1}`]),
  "-mpegts_transport_stream_id", String(b.networkId + i), "-mpegts_original_network_id", String(b.networkId), "-metadata", "service_provider=Simulated"];
/** Encodes ten seconds once, then repeats it, so the pretend broadcasts cost almost no processor time. */
async function prepare(b, i) {
  const names = b.services, file = `${DIR}/${i}.ts`;
  await run(["-filter_threads", "1", ...names.flatMap((n, k) => ["-f", "lavfi", "-i", `testsrc2=size=480x270:rate=25:duration=10,drawtext=fontfile=${font}:text='${n}':x=18:y=18:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.85:boxborderw=8`, "-f", "lavfi", "-i", `sine=frequency=${330 + (i * 3 + k) * 60}:sample_rate=48000:duration=10`]),
    ...names.flatMap((_n, k) => ["-map", `${k * 2}:v`, "-map", `${k * 2 + 1}:a`]), "-c:v", "libx264", "-preset", "ultrafast", "-g", "25", "-bf", "0", "-threads", "1", "-b:v", "400k", "-af", "volume=0.15", "-c:a", "aac", "-b:a", "64k",
    ...layout(b, i), "-f", "mpegts", file]);
  return file;
}

export async function headend(sender) {
  mkdirSync(DIR, { recursive: true });
  const children = [];
  const files = await Promise.all(broadcasts.map(prepare));
  broadcasts.forEach((b, i) => {
    const child = spawn("ffmpeg", ["-nostdin", "-v", "error", "-re", "-stream_loop", "-1", "-i", files[i], "-map", "0", "-c", "copy", ...layout(b, i), "-f", "mpegts", "pipe:1"], { stdio: ["ignore", "pipe", "inherit"] });
    children.push(child);
    let pending = Buffer.alloc(0);
    child.stdout.on("data", (c) => { pending = Buffer.concat([pending, c]); for (; pending.length >= 1316; pending = pending.subarray(1316)) sender.send(pending.subarray(0, 1316), 5000, b.address); });
  });
  const on = (system, khz) => broadcasts.find((b) => b.systems.includes(system) && Math.abs(b.frequency - khz) < 1000);
  /** Runs the receiver on the broadcast's own address, and adds the lock and level lines a tuner would report. */
  const receive = (args) => {
    const at = args.indexOf("-a");
    if (at < 0) return spawn("dvblast", args);
    const end = args.indexOf("-c"), system = args[args.indexOf("-5") + 1], f = Number(args[args.indexOf("-f") + 1]);
    const b = on(system, system.startsWith("DVBS") ? f : f / 1000);
    if (!b) return spawn("sleep", ["infinity"]);
    const level = (n) => Math.round((n + Math.random() * 4) * 655.35);
    const child = spawn("dvblast", ["-D", `${b.address}:5000/udp/ifaddr=127.0.0.1`, ...args.slice(end)]);
    const say = () => child.stdout.emit("data", `<STATUS type="frontend" ber="0" strength="${level(b.strength)}" snr="${level(b.strength + 8)}" />\n`);
    setTimeout(() => { child.stdout.emit("data", '<STATUS type="lock" status="1"/>\n'); say(); }, 700);
    const timer = setInterval(say, 5_000);
    child.once("exit", () => clearInterval(timer));
    return child;
  };
  const ask = ctl(undefined);
  const engine = new Engine({ dir: DIR, spawn: receive, address: () => "127.0.0.1", hasTuner: (a) => a < 2,
    ask: async (socket, ...command) => { const { code, text } = await ask(socket, ...command); return code === 0 && !text.includes("<ERROR") ? text : null; } });
  const look = async (_tuner, t) => {
    await new Promise((r) => setTimeout(r, 120));
    const b = on(t.system, t.frequency);
    return b ? { networkId: b.networkId, streamId: b.networkId, networkName: b.name, others: [],
      services: b.services.map((name, k) => ({ sid: b.first + k, name, provider: "Simulated", kind: "TV", scrambled: false, video: "h264", audio: ["AAC"], number: null, pids: [], pmtPid: 0 })) } : null;
  };
  const tuners = [["Simulated aerial tuner", ["DVBT", "DVBT2", "DVBC"]], ["Simulated satellite tuner", ["DVBS", "DVBS2"]]].map(([name, systems], adapter) => ({ adapter, frontend: 0, name, systems, cardSlot: false }));
  // Keep configuration independent of the ephemeral recordings and sockets.
  const state = "/var/lib/headend-service/config.json";
  const save = (next) => keep(state, JSON.stringify(next));
  await engine.apply(await kept(state, text => config.parse(JSON.parse(text))) ?? EMPTY);
  engine.start();
  return { app: buildApp({ engine, tuners: async () => tuners, version: () => "simulator", save, look, ctl: ask }),
    stop: async () => { children.forEach((c) => c.kill()); await engine.stop(); rmSync(DIR, { recursive: true, force: true }); } };
}
