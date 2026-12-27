// Isolated QEMU fixtures only. Both routers offer the same upstream test service.
import { createServer } from "node:http";
import { createServer as tcpServer, connect } from "node:net";
import { createSocket } from "node:dgram";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { createProxy } from "../../casting-proxy/src/app.ts";
import { FormatReader, hasTsPacket } from "../../iptv-probe/src/ts.ts";
import { nftRuleset } from "../../portal-service/src/generators.ts";
import { execFileSync } from "node:child_process";

const origin = "172.20.0.1",
  backendUrl = "http://" + origin + ":9400";
const session = "0123456789abcdef",
  sharedSecret = "lab-only";
const castURL = "/api/proxy/discovery/" + session;
const role = process.argv[2];
const report = (name, x) => {
  writeFileSync("/tmp/" + name + ".tmp", JSON.stringify(x));
  renameSync("/tmp/" + name + ".tmp", "/tmp/" + name);
};
function upstream() {
  const segment = readFileSync("program.ts");
  const udp = createSocket("udp4");
  udp.on("message", (data, r) => udp.send(Buffer.concat([Buffer.from(role + ":"), data]), r.port, r.address));
  udp.bind(9401, origin);
  const bulk = createSocket("udp4");
  let bytes = 0;
  bulk.on("message", (data, r) => {
    bytes += data.length;
    if (bytes % 240000 === 0) bulk.send(role + ":" + bytes, r.port, r.address);
  });
  bulk.bind(9402, origin);
  createServer((req, res) => {
    res.setHeader("x-path", role);
    if (/^\/tv\/\d+\.ts$/.test(req.url)) {
      res.setHeader("x-segment", req.url);
      res.setHeader("Connection", "close");
      return res.end(segment);
    }
    const h = req.headers;
    if (
      req.url.replace(/&retry=1$/, "") === "/api/sessions/" + session + "/authorize-proxy?guestDeviceId=phone" &&
      h.authorization === "Bearer guest" &&
      h["x-proxy-secret"] === sharedSecret &&
      h["x-cast-client-ip"] === "10.10.20.2"
    ) {
      return res.end(
        JSON.stringify({
          authorized: true,
          roomNumber: "201",
          chromecastIp: "10.10.30.20",
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        }),
      );
    }
    res.writeHead(403);
    res.end();
  }).listen(9400, origin);
}
async function edge() {
  const guestIf = "port2",
    ip = "10.10.20.2";
  const mac = execFileSync("ip", ["netns", "exec", "guest", "cat", "/sys/class/net/ve/address"], {
    encoding: "utf8",
  }).trim();
  const rules = nftRuleset({ guestIf, subnet: "10.10.20.0/24", gatewayIp: "10.10.20.1", wanIf: "port1" }, [
    { ip, mac },
  ]);
  execFileSync("nft", ["-f", "-"], { input: rules });
  const { app } = createProxy({ backendUrl, sharedSecret });
  await app.listen({ host: "10.10.20.1", port: 8080 });
  report("ready", true);
  const sample = readFileSync("program.ts"),
    f = new FormatReader();
  let start = 0,
    stalls = 0,
    retries = 0,
    minBuffer = Infinity;
  const paths = { peer: 0, backup: 0 };
  for (let id = 0; !existsSync("/tmp/finish");) {
    const url = "/tv/" + id + ".ts";
    let packet, res;
    try {
      res = await fetch(backendUrl + url, { signal: AbortSignal.timeout(1100) });
      packet = Buffer.from(await res.arrayBuffer());
    } catch {
      if (++retries > 60) throw Error("Media retry budget exceeded");
      await sleep(50);
      continue;
    }
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-segment"), url);
    assert.ok(packet.equals(sample) && hasTsPacket(packet, false));
    f.push(packet, false);
    assert.equal(f.get()?.video, "mpeg2");
    assert.equal(f.get()?.audio, "mp2");
    const path = res.headers.get("x-path");
    assert.ok(Object.hasOwn(paths, path));
    paths[path]++;
    if (id === 3) start = performance.now();
    if (id >= 3) {
      // One-second segments. Model a player with a three-second starting buffer.
      const remaining = Math.floor(id * 1000 - (performance.now() - start));
      if (remaining < 0) stalls++;
      minBuffer = Math.min(minBuffer, remaining);
      report("tv", { segments: id + 1, retries, stalls, minBuffer, paths });
      await sleep(Math.max(0, remaining - 2000));
    }
    id++;
  }
}
async function verifyPortal() {
  // Same MAC with an unregistered IP must not reach the working WAN responder.
  await new Promise((resolve, reject) => {
    const socket = connect({ host: "192.0.2.2", port: 9700, localAddress: "10.10.20.3" });
    socket.on("connect", () => reject(Error("Unregistered guest reached the WAN")));
    socket.on("error", reject);
    socket.setTimeout(750, () => {
      socket.destroy();
      resolve();
    });
  });
}
async function guest() {
  const cast = (proof) =>
    fetch("http://10.10.20.1:8080" + castURL, {
      headers: { "x-guest-device-id": "phone", authorization: "Bearer " + proof },
      signal: AbortSignal.timeout(5000),
    });
  assert.equal((await cast("other-room")).status, 401);
  await verifyPortal();
  const conn = connect(9700, "192.0.2.2");
  let echoes = 0,
    last = 0,
    maxGap = 0;
  conn.on("close", () => {
    throw Error("Guest session disconnected");
  });
  conn.on("data", (b) => {
    const now = performance.now();
    if (last) maxGap = Math.max(maxGap, Math.round(now - last));
    last = now;
    echoes += b.length;
  });
  setInterval(() => conn.write("x"), 150);
  let calls = 0,
    slowest = 0;
  while (!existsSync("/tmp/finish")) {
    const t = performance.now();
    const r = await cast("guest");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { roomNumber: "201", chromecastIp: "10.10.30.20" });
    slowest = Math.max(slowest, Math.round(performance.now() - t));
    report("guest", { echoes, maxGap, calls: ++calls, slowest });
    await sleep(350);
  }
  assert.equal((await cast("other-room")).status, 401);
  await verifyPortal();
  report("isolation", true);
}
async function main() {
  if (role === "peer" || role === "backup") upstream();
  else if (role === "outside") tcpServer((s) => s.pipe(s)).listen(9700, "192.0.2.2");
  else if (role === "guest") await guest();
  else if (role === "edge") await edge();
  else throw Error("Unknown lab role");
}
main().catch((err) => {
  console.error(err);
  report(role + "-error", String(err));
  process.exit(1);
});
