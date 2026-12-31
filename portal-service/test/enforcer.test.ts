import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Enforcer } from "../src/enforcer.js";
import { FakeRunner } from "./fake-runner.js";

const A = { mac: "aa:bb:cc:dd:ee:01", ip: "10.10.20.37", downKbps: 10000, upKbps: 5000 };
const B = { mac: "aa:bb:cc:dd:ee:02", ip: "10.10.20.38", downKbps: 10000, upKbps: 5000 };

let dir: string;
let runner: FakeRunner;
let ports: { role: string; interfaceName: string }[];
let enforcer: Enforcer;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "portal-"));
  runner = new FakeRunner();
  ports = [
    { role: "WAN", interfaceName: "port1" },
    { role: "HOTSPOT", interfaceName: "port2" },
  ];
  enforcer = new Enforcer(runner, async () => ports, {
    nftPath: path.join(dir, "portal.nft"),
    dnsmasqConfPath: path.join(dir, "dnsmasq.conf"),
    leasesPath: path.join(dir, "leases"),
    stateDir: dir,
  });
});

describe("Enforcer.start", () => {
  it("sets up dnsmasq, shaping and an empty allow set, and is not yet applied", async () => {
    await enforcer.start();
    const calls = runner.take();
    expect(readFileSync(path.join(dir, "dnsmasq.conf"), "utf8")).toContain("interface=port2");
    expect(calls).toContain("systemctl restart dnsmasq");
    expect(calls).toContain("tc qdisc add dev port2 root handle 1: htb default 1");
    expect(calls).toContain(`nft -f ${path.join(dir, "portal.nft")}`);
    expect(readFileSync(path.join(dir, "portal.nft"), "utf8")).not.toContain("elements");
    expect(enforcer.applied).toBe(false);
  });

  it("loads the empty allow set before starting dnsmasq", async () => {
    await enforcer.start();
    const calls = runner.take();
    expect(calls.indexOf(`nft -f ${path.join(dir, "portal.nft")}`)).toBeLessThan(calls.indexOf("systemctl restart dnsmasq"));
  });

  it("restores the last applied list after a restart, so signed-in guests stay online", async () => {
    await enforcer.start();
    await enforcer.apply([A]);
    runner.take();
    const restarted = new Enforcer(runner, async () => ports, {
      nftPath: path.join(dir, "portal.nft"),
      dnsmasqConfPath: path.join(dir, "dnsmasq.conf"),
      leasesPath: path.join(dir, "leases"),
      stateDir: dir,
    });
    await restarted.start();
    const calls = runner.take();
    expect(readFileSync(path.join(dir, "portal.nft"), "utf8")).toContain(`${A.mac} . ${A.ip}`);
    expect(calls.some((c) => c.startsWith("tc class add dev port2") && c.includes("rate 10000kbit"))).toBe(true);
    // Still blocked first: the empty set loads before dnsmasq hands out addresses.
    expect(calls.indexOf(`nft -f ${path.join(dir, "portal.nft")}`)).toBeLessThan(calls.indexOf("systemctl restart dnsmasq"));
    // The backend hasn't confirmed this list yet.
    expect(restarted.applied).toBe(false);
  });

  it("starts normally when the saved list was cut short by a power loss", async () => {
    writeFileSync(path.join(dir, "allowlist.json"), "");
    await expect(enforcer.start()).resolves.toBeUndefined();
    expect(runner.take()).toContain("systemctl restart dnsmasq");
  });

  it("keeps going when best-effort setup deletes fail", async () => {
    runner.failOn = (c) => c.includes(" del ");
    await expect(enforcer.start()).resolves.toBeUndefined();
  });
});

describe("Enforcer.apply", () => {
  beforeEach(async () => {
    await enforcer.start();
    runner.take();
  });

  it("loads the allow set and adds shaping for a new device", async () => {
    await enforcer.apply([A]);
    const calls = runner.take();
    expect(readFileSync(path.join(dir, "portal.nft"), "utf8")).toContain("aa:bb:cc:dd:ee:01 . 10.10.20.37");
    expect(calls).toContain("tc class add dev port2 parent 1: classid 1:25 htb rate 10000kbit ceil 10000kbit");
    expect(enforcer.applied).toBe(true);
  });

  it("removes, changes and keeps devices without rebuilding shaping", async () => {
    await enforcer.apply([A, B]);
    runner.take();
    await enforcer.apply([{ ...B, downKbps: 2000 }]);
    const calls = runner.take();
    expect(calls).toContain("tc class del dev port2 classid 1:25");
    expect(calls).toContain("tc class change dev port2 parent 1: classid 1:26 htb rate 2000kbit ceil 2000kbit");
    expect(calls.some((c) => c.startsWith("tc class add"))).toBe(false);
    expect(calls).not.toContain("tc qdisc add dev port2 root handle 1: htb default 1");
  });

  it("does nothing to shaping when nothing changed", async () => {
    await enforcer.apply([A]);
    runner.take();
    await enforcer.apply([A]);
    expect(runner.take().filter((c) => c.startsWith("tc"))).toEqual([]);
  });

  it("rebuilds everything when the guest port moved", async () => {
    await enforcer.apply([A]);
    runner.take();
    ports = [
      { role: "WAN", interfaceName: "port1" },
      { role: "HOTSPOT", interfaceName: "port4" },
    ];
    await enforcer.apply([A]);
    const calls = runner.take();
    expect(calls).toContain("systemctl restart dnsmasq");
    expect(calls).toContain("tc qdisc add dev port4 root handle 1: htb default 1");
    expect(calls).toContain("tc class add dev port4 parent 1: classid 1:25 htb rate 10000kbit ceil 10000kbit");
  });

  it("rejects and keeps the previous state when nft refuses the ruleset", async () => {
    await enforcer.apply([A]);
    runner.take();
    runner.failOn = (c) => c.startsWith("nft -f");
    await expect(enforcer.apply([A, B])).rejects.toThrow(/nft/);
    expect(runner.take().some((c) => c.includes("1:26"))).toBe(false);
    runner.failOn = null;
    await enforcer.apply([A, B]);
    expect(runner.take()).toContain("tc class add dev port2 parent 1: classid 1:26 htb rate 10000kbit ceil 10000kbit");
  });

  it("retries a device whose shaping failed on the next apply", async () => {
    runner.failOn = (c) => c.startsWith("tc class add dev port2 parent 1: classid 1:25");
    await expect(enforcer.apply([A])).rejects.toThrow(/shaping/);
    runner.failOn = null;
    runner.take();
    await enforcer.apply([A]);
    expect(runner.take()).toContain("tc class add dev port2 parent 1: classid 1:25 htb rate 10000kbit ceil 10000kbit");
  });
});

describe("Enforcer with many guests", () => {
  const nft = () => readFileSync(path.join(dir, "portal.nft"), "utf8");
  const many = Array.from({ length: 200 }, (_, i) => ({ mac: `aa:bb:cc:dd:01:${(i + 16).toString(16).padStart(2, "0")}`, ip: `10.10.20.${i + 10}`, downKbps: 10000, upKbps: 5000 }));
  beforeEach(async () => { await enforcer.start(); runner.take(); });

  it("keeps guests online while their speed changes", async () => {
    await enforcer.apply([A, B]);
    const without: string[] = [];
    runner.failOn = (c) => { if (c.startsWith("nft -f") && !nft().includes(A.mac)) without.push(c); return false; };
    await enforcer.apply([{ ...A, downKbps: 6000 }, B]);
    expect(without).toEqual([]);
  });

  it("puts a device's shaping back when its speed can't be changed in place", async () => {
    await enforcer.apply([A]);
    runner.take();
    runner.failOn = (c) => c.startsWith("tc class change");
    await enforcer.apply([{ ...A, downKbps: 6000 }]);
    expect(runner.take()).toContain("tc class add dev port2 parent 1: classid 1:25 htb rate 6000kbit ceil 6000kbit");
    expect(nft()).toContain(A.mac);
  });

  it("takes a device offline rather than leave it without a limit", async () => {
    await enforcer.apply([A, B]);
    runner.failOn = (c) => /^tc class (change|add) .*classid 1:25 /.test(c);
    await expect(enforcer.apply([{ ...A, downKbps: 6000 }, B])).rejects.toThrow(/shaping/);
    expect(nft()).not.toContain(A.mac);
    expect(nft()).toContain(B.mac);
  });

  it("changes many devices with a handful of commands", async () => {
    await enforcer.apply(many);
    expect(runner.take().length).toBeLessThan(10);
    expect(readFileSync(path.join(dir, "shaping.batch"), "utf8")).toContain("class add dev port2 parent 1: classid 1:25 htb rate 10000kbit ceil 10000kbit\n");
    await enforcer.apply([]);
    expect(runner.take().length).toBeLessThan(10);
  });

  it("goes device by device when the batch is refused, so one bad device doesn't stop the rest", async () => {
    runner.failOn = (c) => c.startsWith("tc -batch") || c.includes("classid 1:25 ");
    await expect(enforcer.apply(many)).rejects.toThrow(/10\.10\.20\.37$/);
    expect(nft()).not.toContain("10.10.20.37");
    expect(nft()).toContain("10.10.20.38");
  });
});

describe("Enforcer.counters and lookup", () => {
  beforeEach(async () => {
    await enforcer.start();
    await enforcer.apply([A]);
  });

  it("reports cumulative bytes per applied device", async () => {
    runner.answers = [
      { prefix: "tc -s -j class show dev port2", stdout: JSON.stringify([{ handle: "1:25", stats: { bytes: 5000 } }]) },
      { prefix: "tc -s -j class show dev ifb-guest", stdout: JSON.stringify([{ handle: "1:25", stats: { bytes: 700 } }]) },
    ];
    expect(await enforcer.counters()).toEqual([{ mac: A.mac, ip: A.ip, down: 5000, up: 700 }]);
  });

  it("returns only current guest leases for isolation monitoring", async () => {
    writeFileSync(path.join(dir, "leases"), [
      "1 " + A.mac + " " + A.ip + " expired *",
      "0 " + B.mac + " " + B.ip + " active *",
      "0 " + A.mac + " 192.0.2.1 private *",
    ].join("\n"));
    expect(await enforcer.guestLeases()).toEqual([[B.ip, B.mac]]);
  });

  it("finds a MAC in the leases file first, then the neighbour table", async () => {
    writeFileSync(path.join(dir, "leases"), "0 aa:bb:cc:dd:ee:09 10.10.20.50 phone *\n");
    expect(await enforcer.lookup("10.10.20.50")).toBe("aa:bb:cc:dd:ee:09");
    runner.answers = [
      { prefix: "ip -j neigh show dev port2", stdout: JSON.stringify([{ dst: "10.10.20.60", lladdr: "aa:bb:cc:dd:ee:10", state: ["STALE"] }]) },
    ];
    expect(await enforcer.lookup("10.10.20.60")).toBe("aa:bb:cc:dd:ee:10");
    expect(await enforcer.lookup("10.10.20.70")).toBeNull();
  });

  it("never identifies a device outside the guest subnet", async () => {
    // A staff PC on the management LAN is in the neighbour table too; it must not get a session.
    runner.answers = [{ prefix: "ip -j neigh show", stdout: JSON.stringify([{ dst: "10.10.40.20", lladdr: "aa:bb:cc:dd:ee:11", state: ["REACHABLE"] }]) }];
    expect(await enforcer.lookup("10.10.40.20")).toBeNull();
  });

  it("finds the guest-subnet IP a fixed device holds, never a management LAN one", async () => {
    writeFileSync(path.join(dir, "leases"), "0 aa:bb:cc:dd:ee:20 10.10.20.80 printer *\n");
    expect(await enforcer.ipOf("aa:bb:cc:dd:ee:20")).toBe("10.10.20.80");
    runner.answers = [{ prefix: "ip -j neigh show", stdout: JSON.stringify([
      { dst: "10.10.40.21", lladdr: "aa:bb:cc:dd:ee:21", state: ["REACHABLE"] },
      { dst: "10.10.20.81", lladdr: "aa:bb:cc:dd:ee:22", state: ["STALE"] },
    ]) }];
    expect(await enforcer.ipOf("aa:bb:cc:dd:ee:22")).toBe("10.10.20.81");
    expect(await enforcer.ipOf("aa:bb:cc:dd:ee:21")).toBeNull();
    expect(await enforcer.ipOf("not-a-mac")).toBeNull();
  });
});

it("gates admissions on QoS and separates matching host numbers across guest ports",async()=>{
  const extra={interfaceName:"port4",role:"HOTSPOT",subnet:"172.20.0.0/24",qos:{downKbps:8000,upKbps:2500,priorityKbps:5000}}
  ports.push({interfaceName:"port3",role:"WAN"},extra)
  await enforcer.start()
  expect(enforcer.portalUrl("172.20.0.37")).toContain("172.20.0.1:")
  const guest={...B,ip:"172.20.0.37"}
  runner.failOn=c=>c.startsWith("tc class add dev ifb-port4")
  await expect(enforcer.apply([A,guest])).rejects.toThrow(/shaping/)
  const nft=()=>readFileSync(path.join(dir,"portal.nft"),"utf8")
  expect(nft()).toContain(A.mac)
  expect(nft()).not.toContain(guest.mac)
  expect(nft()).toContain('iifname "port4" oifname "port3" ether saddr . ip saddr != @allowed_1 drop')
  runner.failOn=null
  runner.take()
  await enforcer.apply([A,guest])
  expect(nft()).toContain(guest.mac)
  const commands=runner.take().join("\n")
  expect(commands).toContain("dev ifb-port4 parent 1:ffff classid 1:25 htb rate 1kbit ceil 2500kbit prio 0")
  expect(commands).toContain("dev port4 parent 1:ffff classid 1:25 htb rate 1kbit ceil 8000kbit prio 0")
})

it("finds a fixed device on any guest network, by lease or neighbour table",async()=>{
  ports.push({interfaceName:"port4",role:"HOTSPOT",subnet:"172.20.0.0/24"} as (typeof ports)[number])
  await enforcer.start()
  writeFileSync(path.join(dir,"leases"),"0 aa:bb:cc:dd:ee:30 172.20.0.80 printer *\n")
  expect(await enforcer.ipOf("aa:bb:cc:dd:ee:30")).toBe("172.20.0.80")
  runner.answers=[
    {prefix:"ip -j neigh show dev port4",stdout:JSON.stringify([
      {dst:"172.20.0.81",lladdr:"aa:bb:cc:dd:ee:31",state:["STALE"]},
      {dst:"10.10.20.82",lladdr:"aa:bb:cc:dd:ee:32",state:["STALE"]}])},
  ]
  expect(await enforcer.ipOf("aa:bb:cc:dd:ee:31")).toBe("172.20.0.81")
  // An address from another guest network is not believed on this port.
  expect(await enforcer.ipOf("aa:bb:cc:dd:ee:32")).toBeNull()
})

it("keeps website addresses it has learned when guests come and go",async()=>{
  const guest=ports.find(p=>p.role==="HOTSPOT") as (typeof ports)[number] & {preAuthSites?:string[]}
  guest.preAuthSites=["login.example.com"]
  await enforcer.start()
  const sites="nft -f "+path.join(dir,"portal.nft.sites")
  const calls=runner.take()
  // The list must exist before the DNS server starts adding to it.
  expect(calls.indexOf(sites)).toBeGreaterThan(-1)
  expect(calls.indexOf(sites)).toBeLessThan(calls.indexOf("systemctl restart dnsmasq"))
  await enforcer.apply([A])
  await enforcer.apply([A,B])
  expect(runner.take()).not.toContain(sites)
  // Removing the last website closes the list again.
  delete guest.preAuthSites
  await enforcer.apply([A,B])
  expect(runner.take()).toContain(sites)
  expect(readFileSync(path.join(dir,"portal.nft.sites"),"utf8")).not.toContain("accept")
  expect(readFileSync(path.join(dir,"portal.nft.sites"),"utf8")).not.toContain("set sites")
})
