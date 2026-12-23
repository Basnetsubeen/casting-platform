import { spawn, execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync, promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { buildApp } from "./app.js";
import { config, EMPTY, tuneArgs, type Config, type Tuning } from "./config.js";
import { ctl, type Identity } from "./ctl.js";
import { Engine } from "./engine.js";
import { Tables, tags, type Mux } from "./tables.js";
import { readTuner, tunerPaths, type Tuner } from "./tuners.js";

const socketPath = process.env.HEADEND_SOCKET_PATH ?? "/run/headend-service/headend.sock";
const statePath = path.join(process.env.STATE_DIRECTORY ?? "/var/lib/headend-service", "config.json");
const work = path.join(process.env.RUNTIME_DIRECTORY ?? "/run/headend-service", "engine");
// Development only: Docker Desktop can't bind-mount a host socket.
const tcpPort = Number(process.env.HEADEND_TCP_PORT) || 0;

// The engine reads whatever a broadcaster sends, so it never runs as root. The video group owns the tuners.
const group = (name: string) => Number(new RegExp(`^${name}:[^:]*:(\\d+)`, "m").exec(readFileSync("/etc/group", "utf8"))?.[1]);
const as: Identity = process.getuid?.() === 0 ? { uid: 65534, gid: group("video") || 65534 } : undefined;
const share = async (file: string) => { if (as) await fs.chown(file, as.uid, as.gid); };
const address = (name: string | null) => (name && os.networkInterfaces()[name]?.find((a) => a.family === "IPv4")?.address) || null;
const run = (args: string[]) => spawn("dvblast", args, { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, LANG: "C.UTF-8" }, ...as });
const ask = ctl(as);

let known: { at: number; list: Tuner[] } = { at: 0, list: [] };
async function tuners(): Promise<Tuner[]> {
  const paths = tunerPaths();
  if (known.at && Date.now() - known.at < 60_000 && known.list.length === paths.length) return known.list;
  const list = await Promise.all(paths.map((p) => new Promise<Tuner>((done) =>
    // Its name and abilities are read without tuning it.
    execFile("dvb-fe-tool", ["-a", String(p.adapter), "-f", String(p.frontend)], { timeout: 5_000, ...as }, (_e, out, err) => done({ ...p, ...readTuner(String(out) + String(err)) })))));
  known = { at: Date.now(), list };
  return list;
}

/** Tunes a free tuner to one frequency and lists what is there. Null when nothing locks. */
async function look(tuner: { adapter: number; frontend: number }, t: Tuning, stopped: () => boolean): Promise<Mux | null> {
  const files = { config: path.join(work, "scan.conf"), socket: path.join(work, "scan.sock") };
  await fs.writeFile(files.config, ""); await share(files.config); await fs.rm(files.socket, { force: true });
  const child = run([...tuneArgs(tuner.adapter, tuner.frontend, t), "-c", files.config, "-r", files.socket, "-x", "xml", "-w", "-q", "-q"]);
  const tables = new Tables();
  let locked = false, buffer = "", ended = false;
  child.stdout!.setEncoding("utf8").on("data", (c: string) => {
    buffer += c;
    for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
      const line = buffer.slice(0, end);
      if (/^<(PAT|PMT|SDT|NIT)[ >]/.test(line)) tables.table(line);
      const s = /^<STATUS/.test(line) ? tags(line).next().value : null;
      if (s && s.attrs.type === "lock") locked = s.attrs.status === "1";
    }
  });
  child.stderr!.resume();
  child.once("exit", () => { ended = true; }); child.once("error", () => { ended = true; });
  const wait = async (ms: number, until: () => boolean) => { const end = Date.now() + ms; while (!ended && !stopped() && Date.now() < end && !until()) await new Promise((r) => setTimeout(r, 200)); };
  await wait(4_000, () => locked);
  const complete = () => { const v = tables.view(); return v.services.length > 0 && v.networkId !== null && v.others.length > 0 && v.services.every((s) => s.pids.length > 0); };
  // Networks repeat their own list only every ten seconds.
  if (locked) await wait(11_000, complete);
  if (!ended) { const gone = new Promise((r) => child.once("exit", r)); child.kill("SIGKILL"); await gone; }
  return locked ? tables.view() : null;
}

async function main(): Promise<void> {
  await fs.rm(work, { recursive: true, force: true });
  // The engine has to pass through the parent folder to reach its own.
  await fs.mkdir(path.dirname(work), { recursive: true, mode: 0o755 });
  await fs.mkdir(work, { mode: 0o700 });
  await share(work);
  const found = spawnSync("dvblast", ["-V"], { encoding: "utf8" });
  const version = found.error ? null : /\d+(\.\d+)+/.exec(found.stdout + found.stderr)?.[0] ?? "installed";

  const engine = new Engine({
    dir: work, spawn: run, address, share, hasTuner: (a, f) => existsSync(`/dev/dvb/adapter${a}/frontend${f}`),
    ask: async (socket, ...command) => { const { code, text } = await ask(socket, ...command); return code === 0 && !text.includes("<ERROR") ? text : null; },
  });
  const save = async (c: Config) => {
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(statePath + ".new", JSON.stringify(c), { mode: 0o600 });
    await fs.rename(statePath + ".new", statePath);
  };
  const app = buildApp({ engine, tuners, version: () => version, save, look, ctl: ask });
  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.rm(socketPath, { force: true });
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
  const tcp = tcpPort ? http.createServer((req, res) => app.routing(req, res)) : null;
  tcp?.listen(tcpPort, process.env.HEADEND_TCP_HOST ?? "127.0.0.1");

  // TV comes back after a restart without waiting for the API.
  const saved = await fs.readFile(statePath, "utf8").then((t) => config.parse(JSON.parse(t))).catch(() => EMPTY);
  await engine.apply(saved);
  engine.start();
  const stop = async () => { tcp?.close(); await app.close(); await engine.stop(); process.exit(0); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
