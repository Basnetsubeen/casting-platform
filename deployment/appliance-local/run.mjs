// Local development only. The real services run here with pretend devices, traffic and ports.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import tls from "node:tls";
import { crc32, deflateSync } from "node:zlib";
import mdns from "./device-manager/node_modules/multicast-dns/index.js";
import { Air } from "./device-manager/dist/air.js";
import { buildApp as deviceApp } from "./device-manager/dist/app.js";
import { CastLive, dayOf } from "./device-manager/dist/cast-live.js";
import { CastQuality } from "./device-manager/dist/cast-quality.js";
import { NS, decodeCastMessage, encodeCastMessage, splitFrames } from "./device-manager/dist/castv2.js";
import { Equipment } from "./device-manager/dist/equipment.js";
import { Places } from "./device-manager/dist/places.js";
import { identify } from "./device-manager/dist/identify.js";
import { Monitor as DeviceMonitor } from "./device-manager/dist/monitor.js";
import { Setup, readGuestNetworks } from "./device-manager/dist/setup.js";
import { DeviceStore } from "./device-manager/dist/store.js";
import { pretendSwitches } from "./switches.mjs";
import { pretendWifi, WIFI_KEY, WIFI_PLACE } from "./wifi.mjs";
import { buildApp as statusApp } from "./device-status/dist/app.js";
import { Monitor as PanelMonitor } from "./device-status/dist/monitor.js";
import { ask } from "./device-status/dist/request.js";
import { buildApp as securityApp } from "./security-service/dist/app.js";
import { Inspector } from "./security-service/dist/inspector.js";
import { DEFAULT_PORTS } from "./security-service/dist/networks.js";

if (Object.values(networkInterfaces()).flat().some((ip) => !ip.internal)) throw new Error("The appliance simulator requires network_mode none");
const SOCKETS = "/run/appliance-local", STATE = "/state", PORTS = "/sandbox/ports.json", GUESTS = "/run/network-config-service/guest-network.json";
const GATEWAY = "/run/network-config-service/network-config.sock";
const answer = (out = "", code = 0) => ({ code, stdout: Buffer.isBuffer(out) ? out : Buffer.from(out), stderr: "", timedOut: false, missing: false });
const failed = (error) => console.error(error.message);
const listen = async (app, name) => { rmSync(`${SOCKETS}/${name}.sock`, { force: true }); await app.listen({ path: `${SOCKETS}/${name}.sock` }); };
const some = (least, most) => least + Math.floor(Math.random() * (most - least + 1));

// ---- Pretend TVs and Chromecasts, at addresses that exist only inside this container ----
// The three Chromecasts use the addresses of the sample rooms in backend/prisma/seed.mjs.
const cast = (room, ip, more) => ({ room, ip, kind: "cast-dongle", platform: "chromecast", brand: "Google", model: "Chromecast", wifi: -52, castId: `simulated-${room}`, ...more });
const tv = (room, ip, more) => ({ room, ip, kind: "tv", ...more });
const units = [
  cast("101", "192.168.1.100", { app: "Netflix" }), cast("201", "192.168.1.201"), cast("305", "192.168.1.205", { app: "YouTube", wifi: -79 }),
  tv("101", "10.10.30.101", { platform: "samsung-tizen", brand: "Samsung", model: "HG50AU800" }),
  tv("201", "10.10.30.102", { platform: "lg-webos", brand: "LG", model: "55US662H", off: true }),
  tv("305", "10.10.30.103", { platform: "android-tv", brand: "Philips", model: "50HFL5214U", serial: "SIMULATED305" }),
  // Not set up yet, so it waits under new devices.
  tv(null, "10.10.30.120", { platform: "samsung-tizen", brand: "Samsung", model: "HG43AU800" }),
].map((u) => ({ off: false, volume: { level: 0.4, muted: false }, awake: true, servers: [], ...u, mac: "02:00:" + u.ip.split(".").map((n) => Number(n).toString(16).padStart(2, "0")).join(":").toUpperCase() }));
const at = (ip) => units.find((u) => u.ip === ip.split(":")[0] && !u.off);

const MEDIA = "urn:x-cast:com.google.cast.media";
const key = readFileSync("cast.key"), cert = readFileSync("cast.crt");
function castServer(unit) {
  return tls.createServer({ key, cert }, (socket) => {
    let rest = Buffer.alloc(0);
    socket.on("error", () => undefined);
    socket.on("data", (part) => {
      const read = splitFrames(Buffer.concat([rest, part]));
      rest = read.rest;
      for (const message of read.frames.map(decodeCastMessage)) {
        const wanted = JSON.parse(message.payload);
        const reply = (body) => socket.write(encodeCastMessage({ sourceId: message.destinationId, destinationId: message.sourceId, namespace: message.namespace, payload: JSON.stringify(body) }));
        if (message.namespace === NS.heartbeat && wanted.type === "PING") reply({ type: "PONG" });
        if (message.namespace === MEDIA && wanted.type === "LOAD") unit.loaded = Date.now() + 700;
        if (message.namespace === MEDIA && wanted.type === "GET_STATUS" && unit.loaded)
          reply({ type: "MEDIA_STATUS", status: [{ playerState: Date.now() < unit.loaded ? "BUFFERING" : "PLAYING", currentTime: Math.max(0, Date.now() - unit.loaded) / 1000 }] });
        if (message.namespace !== NS.receiver) continue;
        if (wanted.type === "STOP") unit.app = null;
        if (wanted.type === "LAUNCH") unit.app = wanted.appId === "CC1AD845" ? "Default Media Receiver" : wanted.appId;
        if (wanted.type === "SET_VOLUME") Object.assign(unit.volume, wanted.volume);
        const applications = [unit.app ? { appId: unit.app === "Default Media Receiver" ? "CC1AD845" : "SIMULATED", transportId: "1", displayName: unit.app, statusText: "Simulated", sessionId: "1" } : { appId: "E8C28D3C", isIdleScreen: true }];
        socket.write(encodeCastMessage({ sourceId: "receiver-0", destinationId: "sender-0", namespace: NS.receiver,
          payload: JSON.stringify({ type: "RECEIVER_STATUS", requestId: wanted.requestId, status: { applications, volume: unit.volume } }) }));
      }
    });
  });
}
const page = (unit, path, body) => http.createServer((req, res) => {
  if (req.url === "/setup/reboot") { res.end(); restart(unit); return; }
  res.writeHead(req.url.startsWith(path) ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body));
});
async function start(unit) {
  const ports = unit.platform === "chromecast" ? [[8009, castServer(unit)], [8008, page(unit, "/setup/eureka_info", { name: `Room ${unit.room}`, build_info: { cast_build_revision: "1.56.simulated" },
      device_info: { model_name: unit.model, manufacturer: "Google Inc.", mac_address: unit.mac }, wifi: { signal_level: unit.wifi } })]]
    : unit.platform === "samsung-tizen" ? [[8001, page(unit, "/api/v2", { device: { type: "Samsung SmartTV", modelName: unit.model, firmwareVersion: "SIMULATED-1290" } })]]
    : unit.platform === "android-tv" ? [[5555, http.createServer()], [8009, castServer(unit)]] : [];
  unit.servers = ports.map(([, server]) => server);
  await Promise.all(ports.map(([port, server]) => new Promise((done, fail) => server.once("error", fail).listen(port, unit.ip, done))));
  unit.off = false;
}
function restart(unit) {
  if (unit.off) return;
  unit.off = true;
  unit.servers.forEach((s) => s.close());
  Object.assign(unit, { app: null, awake: true });
  setTimeout(() => start(unit).catch(failed), 20_000);
}
const ip = (...args) => { const { status, stderr } = spawnSync("ip", args); if (status) throw new Error(`ip ${args.join(" ")}: ${stderr}`); };
ip("link", "add", "vlan30", "type", "dummy");
ip("addr", "add", "10.10.30.1/24", "dev", "vlan30");
ip("link", "set", "vlan30", "up", "multicast", "on");
for (const u of units.filter((u) => !u.off)) ip("addr", "add", u.ip + "/32", "dev", "lo");
await Promise.all(units.filter((u) => !u.off).map(start));

const SERVICE = "_googlecast._tcp.local";
const names = mdns({ interface: "10.10.30.1", bind: "0.0.0.0", reuseAddr: true });
names.on("query", ({ questions }) => {
  if (!questions.some((q) => q.name === SERVICE)) return;
  for (const u of units.filter((u) => u.castId && !u.off)) {
    const instance = `${u.castId}.${SERVICE}`, target = `${u.castId}.local`;
    names.respond({ answers: [{ name: SERVICE, type: "PTR", data: instance }, { name: instance, type: "SRV", data: { port: 8009, target } },
      { name: instance, type: "TXT", data: [`id=${u.castId}`, `md=${u.model}`, `fn=Room ${u.room}`] }, { name: target, type: "A", data: u.ip }] });
  }
});

/** A colour-bar picture, for the Screenshot action. */
function picture(width = 480, height = 270) {
  const bars = [[230, 230, 230], [220, 200, 40], [40, 190, 200], [50, 180, 80], [190, 60, 170], [200, 50, 50], [40, 70, 190]];
  const row = Buffer.concat([Buffer.alloc(1), ...Array.from({ length: width }, (_, x) => Buffer.from(bars[Math.floor((x * bars.length) / width)]))]);
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2], 8);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}
function adb(args) {
  if (args[0] === "connect") return answer(at(args[1]) ? "connected" : "failed");
  const unit = at(args[1]), what = args.slice(2).join(" ");
  if (!unit) return answer("", 1);
  if (what === "get-state") return answer("device");
  if (what === "reboot") { restart(unit); return answer(); }
  if (what.includes("screencap")) return answer(picture());
  if (what.startsWith("logcat")) return answer("I/Simulated: this TV is a local simulation\n");
  if (what.includes("mCurrentFocus")) return answer("mCurrentFocus=Window{1 u0 com.example.simulated/.Main}");
  const pressed = /keyevent (\d+)/.exec(what)?.[1];
  if (pressed) { unit.awake = pressed === "26" ? !unit.awake : pressed === "223" ? false : pressed === "224" ? true : unit.awake; return answer(); }
  if (what.includes("getprop")) return answer([`[ro.product.model]: [${unit.model}]\n[ro.product.manufacturer]: [${unit.brand}]\n[ro.build.version.release]: [11]\n[ro.build.display.id]: [SIMULATED]\n[ro.serialno]: [${unit.serial}]\n`,
    `\nmWakefulness=${unit.awake ? "Awake" : "Asleep"}\n`, `\n${unit.mac}\n`].join("__HOTELGW__"));
  return answer();
}
const tvRunner = { run: async (cmd, args) => (cmd === "ping" ? (at(args.at(-1)) ? answer(`time=${some(1, 9)}.2 ms`) : answer("", 1)) : adb(args)) };

const deviceFile = join(STATE, "devices.json"), firstStart = !existsSync(deviceFile);
const store = new DeviceStore(deviceFile);
await store.load();
const devices = new DeviceMonitor(store, { runner: tvRunner, adbPath: "adb" });
const setup = new Setup(store, devices, { identify, guestNetworks: () => readGuestNetworks(existsSync(GUESTS) ? GUESTS : undefined),
  sightings: async () => units.filter((u) => !u.off).map(({ ip, mac, castId }) => ({ ip, mac, castId })) });
if (firstStart) {
  for (const u of units.filter((u) => u.room))
    await devices.create({ name: `Room ${u.room} ${u.kind === "tv" ? "TV" : "Chromecast"}`, kind: u.kind, platform: u.platform, brand: u.brand, model: u.model, roomNumber: u.room, ip: u.ip, mac: u.mac, castId: u.castId,
      notes: "Simulated on this computer. No real device." }, "Local simulator");
  await setup.setNetworks(["10.10.30.0/24"], "Local simulator");
}
const quality = new CastQuality(join(STATE, "cast-quality.json"), dayOf);
await quality.load();
const casting = new CastLive(store, join(STATE, "casting.json"), { quality, clip: (server) => `http://${server}:5173/cast-test.mp4` });
await casting.load();
// The switches carry the networks this simulator sends out, guests' first.
const vlans = (existsSync(PORTS) ? JSON.parse(readFileSync(PORTS, "utf8")).ports : []).flatMap((p) => p.tags ?? []).sort((a, b) => Number(b.service === "GUEST") - Number(a.service === "GUEST")).map((t) => t.id);
const OWN = "02:00:00:00:00:01", switches = pretendSwitches(units.filter((u) => !u.off).map((u) => u.mac), undefined, vlans.length ? vlans : undefined, OWN);
const equipment = new Equipment(join(STATE, "equipment.json"), { open: switches.open, guestNetworks: () => readGuestNetworks(existsSync(GUESTS) ? GUESTS : undefined), own: () => OWN });
await equipment.load();
const places = new Places(join(STATE, "places.json"), store, devices, equipment);
await places.load();
const air = new Air(join(STATE, "air.json"), { meraki: await pretendWifi() });
await air.load();
if (!existsSync(join(STATE, "air.json"))) await air.set({ kind: "meraki", key: WIFI_KEY, place: WIFI_PLACE, changes: true });
await listen(deviceApp({ store, monitor: devices, setup, casting, equipment, places, air }), "device-manager");
air.start();
equipment.start();
places.start();
// The gateway simulator may still be starting, and no password is sent before the guest networks are known.
const fill = () => switches.fill(equipment).catch(() => setTimeout(fill, 10_000));
if (!existsSync(join(STATE, "equipment.json"))) void fill();
casting.start();
devices.start(30_000);
setup.start(60_000);

// ---- Guest Wi-Fi, in its own practice mode ----
const portal = spawn(process.execPath, ["portal-service/dist/index.js"], { stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, PORTAL_DRY_RUN: "1", PORTS_CONFIG_PATH: PORTS, PORTAL_STATE_DIR: join(STATE, "portal"), PORTAL_SERVICE_SOCKET_PATH: `${SOCKETS}/portal.sock` } });
portal.on("exit", () => void stop(1));

// ---- Traffic security. The engine's reports are made up; everything that reads them is real ----
const KINDS = ["MALWARE", "PHISHING", "EXPLOIT", "WEB_SERVER", "MOBILE_MALWARE", "SCAN", "COINMINER", "ATTACK_RESPONSE", "WEB_CLIENT", "FTP"];
const guests = Array.from({ length: 14 }, (_, i) => ({ dst: `10.10.20.${21 + i}`, dev: "port2", lladdr: `02:00:0a:0a:14:${(21 + i).toString(16)}` }));
// Connections as the kernel would list them: guests and three office devices, each growing at its own pace.
const offices = [20, 21, 34].map((n) => ({ dst: `10.10.40.${n}`, dev: "port5" })), started = Date.now(), OPEN = [["youtube", 40], ["netflix", 25], ["microsoft365", 12], ["spotify", 6], [null, 9], [null, 3]];
const flows = [...guests, ...offices].flatMap((d, i) => OPEN.filter((_, j) => (i + j) % 3).map(([app, pace], j) => ({ ip: d.dst, port: 40_000 + i * 10 + j, remote: `192.0.2.${20 + j}`, app, pace: pace * (0.5 + (i % 4) / 3) })));
const connections = () => flows.map((f) => {
  const down = Math.round(((Date.now() - started) / 1000) * f.pace * 12_500 * (1 + 0.3 * Math.sin(Date.now() / 200_000 + f.port)));
  return `ipv4     2 tcp      6 431999 ESTABLISHED src=${f.ip} dst=${f.remote} sport=${f.port} dport=443 packets=9 bytes=${Math.round(down / 14)} src=${f.remote} dst=203.0.113.2 sport=443 dport=${f.port} packets=9 bytes=${down} [ASSURED] mark=0 use=1`;
}).join("\n");
const rules = Array.from({ length: 6000 }, (_, i) =>
  `alert tcp any any -> any any (msg:"ET ${KINDS[i % KINDS.length]} SIMULATED rule ${i + 1}"; metadata: signature_severity ${i % 7 ? "Major" : "Informational"}, confidence ${i % 3 ? "High" : "Medium"}; sid:${2_000_001 + i};)`).join("\n");
const securityDir = join(STATE, "security"), firstPolicy = !existsSync(join(securityDir, "state.json"));
mkdirSync(securityDir, { recursive: true });
const security = new Inspector({ run: async (cmd) => answer(cmd === "tar" ? rules : cmd === "ip" ? JSON.stringify(guests) : cmd === "conntrack" ? connections() : "") },
  // The gateway writes this file on its first change.
  async () => (existsSync(PORTS) ? JSON.parse(readFileSync(PORTS, "utf8")).ports : DEFAULT_PORTS),
  { stateDir: securityDir, now: Date.now, cpus: 2, download: async () => Buffer.from("simulated") });
security.opener.connected(() => undefined);
await security.start();
await listen(securityApp(security), "security");
const report = (event) => security.onEvent(JSON.stringify(event));
const alert = (src_ip, dest_ip, dest_port, signature, category, signature_id, severity, action = "blocked") => report({ event_type: "alert", src_ip, dest_ip, dest_port,
  alert: { action, signature_id, signature: "SIMULATED " + signature, category, metadata: { signature_severity: [severity], confidence: ["High"] } } });
// 192.0.2.0/24, 198.51.100.0/24 and 203.0.113.0/24 are reserved for examples.
const attacks = [
  () => alert(`198.51.100.${some(2, 250)}`, guests[some(0, 13)].dst, 22, "SCAN sign-in guessing from the internet", "Attempted Information Leak", 2_000_001, "Major"),
  () => alert(`203.0.113.${some(2, 250)}`, "10.10.30.101", 8001, "EXPLOIT attempt against a TV", "Attempted Administrator Privilege Gain", 2_000_002, "Critical"),
  () => alert(guests[3].dst, "192.0.2.44", 80, "PHISHING page opened", "Possible Social Engineering", 2_000_003, "Minor"),
  () => alert(guests[8].dst, "192.0.2.61", 443, "Outdated app reporting home", "Potentially Bad Traffic", 2_000_004, "Informational", "allowed"),
];
if (firstPolicy) {
  await security.setPolicy({ threats: "block", traffic: true, tls: { networks: ["port5"] } });
  await security.idle();
  for (const attack of attacks) await attack();
}
const apps = ["netflix", "youtube", "youtube", "disney", "spotify", "instagram", "tiktok", "facebook"];
let bytes = 0;
async function traffic() {
  if (security.status().state === "off") return;
  bytes += some(60, 110) * 1_250_000;
  const pkts = Math.round(bytes / 900);
  await report({ event_type: "stats", stats: { decoder: { pkts, bytes }, ips: { blocked: Math.round(pkts / 90_000) },
    detect: { engines: [{ last_reload: "simulated-" + Math.floor(Date.now() / 20_000), rules_loaded: 6000, rules_failed: 0 }] } } });
  for (const f of flows) if (f.app) await report({ event_type: "alert", src_ip: f.ip, src_port: f.port, dest_ip: f.remote, dest_port: 443, proto: "TCP",
    alert: { action: "allowed", signature_id: 8_950_001, signature: "app", category: "", metadata: { seen: [f.app] } } });
  if (security.status().policy.tls.networks.length) for (let i = some(3, 9); i; i--) {
    const [action, reason, host] = [["inspected", null, "www.example.com"], ["inspected", null, "docs.example.org"], ["bypassed", "banking", "bank.example"], ["bypassed", "pinned", "phone.example"], ["refused", null, "printer-cloud.example"], ["bad_certificate", "CERT_HAS_EXPIRED", "old-supplier.example"]][some(0, 40) < 38 ? some(0, 3) : some(4, 5)];
    security.onOpened(JSON.stringify({ client: offices[some(0, 2)].dst, port: some(40_000, 60_000), address: "192.0.2.10", to: 443, host, action, reason, inner: null }));
  }
  for (let i = some(1, 4); i; i--) await report({ event_type: "alert", src_ip: guests[0].dst, dest_ip: "192.0.2.1",
    alert: { action: "blocked", signature_id: 9_000_001, signature: "app", category: "", metadata: { app: [apps[some(0, 7)]], net: ["port2"] } } });
}
await traffic();
setInterval(() => void traffic().catch(failed), 10_000);
setInterval(() => { if (security.status().policy.threats !== "off") void attacks[some(0, 1)]().catch(failed); }, 15 * 60_000);
setInterval(() => void security.measure().catch(failed), 30_000);
await security.measure();
setInterval(() => void security.tick().then(() => security.persist()).catch(failed), 30_000);

// ---- The box itself: ports, temperature and status light ----
const BOX = "/tmp/box";
const put = (path, value) => { mkdirSync(dirname(join(BOX, path)), { recursive: true }); writeFileSync(join(BOX, path), value); };
const cables = { port1: 1000, port2: 2500, port3: 1000, port5: 1000 }, counted = {};
const field = (type, text) => { const head = Buffer.alloc(2); head.writeUInt16BE((type << 9) | text.length); return Buffer.concat([head, Buffer.from(text)]); };
const frame = Buffer.concat([Buffer.alloc(14), field(2, "\x05Port 1"), field(4, "Simulated trunk"), field(5, "SIMULATED-SWITCH"), Buffer.alloc(2)]), size = Buffer.alloc(8);
size.writeBigUInt64LE(BigInt(frame.length));
put("run/systemd/netif/lldp/3", Buffer.concat([size, frame]));
const services = ["backend", "cms", "tv-landing", "casting-proxy", "device-manager", "portal-service", "security-service", "network-config-service"];
function box() {
  for (const n of [1, 2, 3, 4, 5, 6]) {
    const id = "port" + n, speed = cables[id] ?? 0, sent = (counted[id] = (counted[id] ?? 0) + (speed ? some(2, 12) * 1_250_000 : 0));
    const values = { ifindex: n, address: `02:00:00:00:00:0${n}`, carrier: speed ? 1 : 0, speed: speed || -1, duplex: "full", carrier_changes: 1, "statistics/rx_errors": 0, "statistics/tx_errors": 0,
      "statistics/rx_packets": Math.round(sent / 900), "statistics/rx_bytes": sent, "statistics/tx_bytes": Math.round(sent / 6) };
    for (const [name, value] of Object.entries(values)) put(`sys/class/net/${id}/${name}`, String(value));
  }
  put("sys/class/hwmon/hwmon0/name", "coretemp");
  put("sys/class/hwmon/hwmon0/temp1_input", String(some(44, 51) * 1000));
  put("proc/uptime", String(86_400 + process.uptime()));
  put("var/lib/casting-monitor/status.json", JSON.stringify({ at: Date.now() / 1000, services: Object.fromEntries(services.map((s) => [s, { ok: true }])),
    resources: { memoryFree: 61, diskFree: 72, confirmed: true, release: "Local simulation" }, security: { firewall: "ok", changed: 0, suspicious: 0 } }));
}
box();
const heard = JSON.stringify([...guests, ...units.filter((u) => !u.off).map((u) => ({ dst: u.ip, dev: "vlan30" })), { dst: "10.10.40.20", dev: "port5" }]);
const panel = new PanelMonitor({ root: BOX, stateDir: join(STATE, "status"), now: Date.now, connect: async () => some(8, 15), resolve: async () => true,
  // Restarting is refused: there is no device to restart.
  runner: { run: async (cmd, args) => (cmd === "systemctl" || args[0] === "-m" ? answer("", 1) : cmd === "ip" ? answer(args.includes("route") ? '[{"gateway":"203.0.113.1"}]' : heard) : answer()) },
  gateway: (body) => ask(GATEWAY, body ? "POST" : "GET", "/gateway", body, 60_000), inspection: async () => security.status(), pair: async () => null });
panel.lightFitted = true;
await panel.start();
await listen(statusApp(panel), "status");
setInterval(() => { box(); void panel.tick().catch(failed); }, 10_000);
console.log("Appliance simulator ready");

async function stop(code = 0) { await security.persist().catch(failed); process.exit(code); }
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
