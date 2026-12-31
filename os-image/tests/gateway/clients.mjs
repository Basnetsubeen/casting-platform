// Only run in the isolated guest.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
assert.equal(process.platform, "linux");
assert.equal(readFileSync("/sys/block/vdb/ro", "utf8").trim(), "1", "Require the read-only guest test drive");
assert.equal(import.meta.url, "file:///run/lab/clients.mjs");
const run = (line, input) => {
  const [cmd, ...args] = line.split(" ");
  return execFileSync(cmd, args, {
    encoding: "utf8",
    input,
    timeout: 90000,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
};
const ns = (name) => "ip netns exec " + name + " ";
const log = (...args) => console.log("LAB", ...args);
async function until(fn, seconds = 25) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    try {
      const value = fn();
      if (value) return value;
    } catch (e) {
      if (Date.now() >= end) throw e;
    }
    if (Date.now() >= end) throw Error("Timed out waiting for " + fn);
    await sleep(500);
  }
}
const curl = "curl --max-time 80 -sS --fail-with-body --unix-socket ";
const gw = "/run/network-config-service/network-config.sock ";
function state() {
  return JSON.parse(run(curl + gw + "http://localhost/gateway"));
}
function change(s, action, plan) {
  return JSON.parse(
    run(
      curl + gw + "-H Content-Type:application/json -d @- http://localhost/gateway",
      JSON.stringify({ action, plan, actor: "offline-appliance", base: s.base, changeId: s.pending?.id }),
    ),
  );
}
const listen = (room, port) =>
  spawn("ip", ["netns", "exec", room, "nc", "-k", "-l", "-p", String(port)], { stdio: "ignore" }).unref();
function tcp(room, host, port, pass) {
  const [cmd, ...args] = ((room ? ns(room) : "") + "nc -nvz -w 2 " + host + " " + port).split(" ");
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 6000 });
  assert.equal(r.status, pass ? 0 : 1, room + " -> " + host + ":" + port + " " + r.stderr);
  if (!pass) assert.match(r.stderr, /timed out/i);
}
function addr(room, dev, network) {
  run("ip -n " + room + " addr add " + network + ".2/24 dev " + dev);
  run("ip -n " + room + " route add default via " + network + ".1");
}
function lease(n) {
  const dev = "client" + n;
  run(
    ns("room" + n) + "timeout 30 dhclient -4 -1 -v -pf /run/d" + n + ".pid -lf /run/d" + n + ".leases " + dev,
  );
  const link = JSON.parse(run("ip -n room" + n + " -j -4 address show " + dev))[0];
  return link.addr_info[0];
}
export { run, ns, log, until, state, change, listen, tcp, addr, lease, curl };
