import type { FastifyInstance } from "fastify";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { closeNetworkConfigAgents } from "../src/network-config-client.js";
import { registerNetworkRoutes } from "../src/network-routes.js";
import type { WifiReconciler } from "../src/wifi-reconcile.js";
import { registerWifiRoutes } from "../src/wifi-routes.js";
import { registerAreaRoutes } from "../src/area-routes.js";
import type { Binding } from "../src/areas.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { bearer, buildTestApp } from "./helpers.js";

const ports = (subnet = "10.20.0.0/24") => [
  { portId: "port1", interfaceName: "port1", role: "WAN" },
  { portId: "port2", interfaceName: "port2", role: "HOTSPOT", subnet: "10.10.20.0/24", internet: true, name: "Rooms" },
  { portId: "port3", interfaceName: "port3", role: "VLAN_TRUNK", tags: [
    { id: 30, subnet: "10.10.30.0/24" }, { id: 120, name: "Conference", service: "GUEST", subnet, internet: true, pool: { start: "10.20.0.20", end: "10.20.0.200", lease: 3600 } }] },
];
let dir: string, server: Server | undefined, app: FastifyInstance, store: MemoryWifiStore, auth: Record<string, string>, live: ReturnType<typeof ports>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "portal-net-"));
  const socket = join(dir, "s.sock");
  live = ports();
  server = createServer((_, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ config: { ports: live } })); });
  await new Promise<void>((done) => server!.listen(socket, done));
  store = new MemoryWifiStore();
  const built = await buildTestApp((a) => {
    a.decorate("wifi", store);
    a.decorate("reconciler", { kick: () => undefined, runOnce: async () => undefined } as unknown as WifiReconciler);
    registerNetworkRoutes(a, socket);
    registerWifiRoutes(a, socket);
    registerAreaRoutes(a, socket);
  });
  app = built.app;
  auth = bearer((await built.tokenFor("IT_TECHNICIAN")).token);
});
afterEach(async () => {
  await closeNetworkConfigAgents();
  if (server) await new Promise<void>((done) => server!.close(() => done()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});
const save = (bindings: Binding[], name = "Conference") => app.inject({ method: "POST", url: "/api/wifi/areas", headers: auth, payload:
  { name, kind: "MEETING", bindings, portalId: null, methods: ["code"], freePlanId: null, roomPlanIds: [], vip: [], rememberDays: 0, landingUrl: null, password: null } });
const subnets = async () => (await store.areas()).flatMap((a) => a.bindings.map((b) => b.subnet));

it("lists the guest networks a page can be bound to, wherever they were created", async () => {
  const res = await app.inject({ url: "/api/wifi/networks", headers: auth }), on = { signIn: true, dhcp: true, nat: true, off: false, preAuthSites: [] };
  expect(res.json()).toEqual([
    { id: "port2", name: "Rooms", subnet: "10.10.20.0/24", internet: true, pool: null, ...on },
    { id: "vlan120", name: "Conference", subnet: "10.20.0.0/24", internet: true, pool: { start: "10.20.0.20", end: "10.20.0.200", lease: 3600 }, ...on },
  ]);
});

it("takes the addresses from the chosen network, and refuses one that is not a guest network", async () => {
  expect((await save([{ network: "vlan120", subnet: "10.0.0.0/8" }])).statusCode).toBe(201);
  expect(await subnets()).toEqual(["10.20.0.0/24"]);
  for (const network of ["vlan30", "port9", "vlan121"]) expect((await save([{ network, subnet: "10.10.30.0/24" }], network)).statusCode).toBe(400);
});

it("follows the network when its addresses change, and when a trial change is undone", async () => {
  await save([{ network: "vlan120", subnet: "10.20.0.0/24" }, { subnet: "10.9.0.0/24" }]);
  live = ports("10.66.0.0/24");
  await app.inject({ method: "POST", url: "/api/network/gateway", headers: auth, payload: { action: "apply" } });
  expect(await subnets()).toEqual(["10.66.0.0/24", "10.9.0.0/24"]);
  live = ports();
  await app.inject({ url: "/api/network/gateway", headers: auth });
  expect(await subnets()).toEqual(["10.20.0.0/24", "10.9.0.0/24"]);
});

it("keeps an area whose network was removed, so nothing is lost", async () => {
  await save([{ network: "vlan120", subnet: "10.20.0.0/24" }]);
  live = ports().slice(0, 2);
  await app.inject({ url: "/api/network/gateway", headers: auth });
  expect(await subnets()).toEqual(["10.20.0.0/24"]);
});

it("says so when the network service can't be reached", async () => {
  await new Promise<void>((done) => server!.close(() => done()));
  server = undefined;
  await closeNetworkConfigAgents();
  expect((await app.inject({ url: "/api/wifi/networks", headers: auth })).statusCode).toBe(502);
});
