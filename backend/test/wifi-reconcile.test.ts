import { Experience } from "../src/alerts/experience.js";
import { beforeEach, describe, expect, it } from "vitest";
import type { AllowEntry, PortalClient } from "../src/portal-client.js";
import { WifiReconciler } from "../src/wifi-reconcile.js";
import { MemoryWifiStore } from "../src/wifi-store.js";
import { localDay } from "../src/wifi.js";

class FakeClient implements PortalClient {
  pushed: AllowEntry[][] = [];
  counterRows: { mac: string; ip: string; down: number; up: number }[] = [];
  failPut = false;
  async putAllowlist(entries: AllowEntry[]) {
    if (this.failPut) throw new Error("portal-service down");
    this.pushed.push(entries);
  }
  async counters() {
    return this.counterRows;
  }
  async lookup() {
    return null;
  }
  leases = new Map<string, string>();
  async ipOf(mac: string) {
    return this.leases.get(mac) ?? null;
  }
  async health() {
    return { ok: true, applied: true };
  }
}

const logs: string[] = [];
const log = { error: (o: unknown, m?: string) => logs.push(m ?? String(o)), info: () => undefined };

let store: MemoryWifiStore;
let client: FakeClient;
let now: Date;
let reconciler: WifiReconciler;
let planId: string;

const MAC = "aa:bb:cc:dd:ee:01";
const hours = (h: number) => new Date(now.getTime() + h * 3_600_000);

async function session(patch: Partial<Parameters<MemoryWifiStore["startSession"]>[0]> = {}) {
  return store.startSession({
    mac: MAC,
    ip: "10.10.20.37",
    method: "TERMS",
    planId,
    codeId: null,
    downKbps: 10000,
    upKbps: 5000,
    startedAt: hours(-1),
    expiresAt: hours(5),
    ...patch,
  });
}

beforeEach(async () => {
  store = new MemoryWifiStore();
  client = new FakeClient();
  now = new Date(2026, 11, 3, 12, 0);
  reconciler = new WifiReconciler(store, client, log, () => now);
  planId = (await store.createPlan({ name: "Standard", downKbps: 10000, upKbps: 5000, maxDevices: 3, durationMinutes: 1440 })).id;
  logs.length = 0;
});

describe("WifiReconciler.runOnce", () => {
  it("adds listed devices at their fixed or leased address, ahead of a guest on the same IP", async () => {
    const x = new Experience();
    reconciler = new WifiReconciler(store,client,log,()=>now,x);
    const guest = await session({ ip: "10.10.20.80" });
    x.begin("wifi",guest.id);
    const base = { kind: "PRINTER", downKbps: 2000, upKbps: 2000, createdBy: "it" };
    await store.addAllowedDevice({ ...base, name: "Printer", mac: "aa:bb:cc:dd:ee:20", ip: null });
    await store.addAllowedDevice({ ...base, name: "Phone", mac: "aa:bb:cc:dd:ee:21", ip: "10.10.20.81" });
    await store.addAllowedDevice({ ...base, name: "Scanner (off)", mac: "aa:bb:cc:dd:ee:22", ip: null });
    await store.addAllowedDevice({ ...base, name: "Wrong subnet", mac: "aa:bb:cc:dd:ee:23", ip: "10.10.40.5" });
    client.leases.set("aa:bb:cc:dd:ee:20", "10.10.20.80");
    await reconciler.runOnce();
    expect(x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"}).paths[0])
      .toMatchObject({confirmed:0,pending:0,timedOut:0});
    expect(client.pushed.at(-1)).toEqual([
      { mac: "aa:bb:cc:dd:ee:20", ip: "10.10.20.80", downKbps: 2000, upKbps: 2000 },
      { mac: "aa:bb:cc:dd:ee:21", ip: "10.10.20.81", downKbps: 2000, upKbps: 2000 },
    ]);
  });

  it("rechecks only the current sign-in and never credits a replaced session", async () => {
    const x = new Experience(() => +now);
    const worker = new WifiReconciler(store, client, log, () => now, x);
    const first = await session();
    x.begin("wifi", first.id);
    const next = await session();
    x.begin("wifi", next.id);
    now = new Date(+now + 16000);
    await x.recoverSilent(() => worker.runChecked());
    expect(client.pushed).toHaveLength(1);
    expect(x.report({services:[],conditions:[],skipped:[],events:[],recovery:"active"}).paths[0])
      .toMatchObject({confirmed:1,recovered:1,pending:0,timedOut:0});
  });
  it("pushes active sessions as the allowlist", async () => {
    await session();
    await reconciler.runOnce();
    expect(client.pushed.at(-1)).toEqual([{ mac: MAC, ip: "10.10.20.37", downKbps: 10000, upKbps: 5000 }]);
  });

  it("leaves out a session whose IP is outside the guest subnet, so the rest still go through", async () => {
    await session();
    await session({ mac: "aa:bb:cc:dd:ee:02", ip: "172.18.0.1" });
    await reconciler.runOnce();
    expect(client.pushed.at(-1)).toEqual([{ mac: MAC, ip: "10.10.20.37", downKbps: 10000, upKbps: 5000 }]);
  });

  it("pushes each IP once, keeping the newest session, so one stale row can't block everyone", async () => {
    const old = await session({ startedAt: hours(-3) });
    // Bypass startSession, as two simultaneous sign-ins can.
    store.sessions.set("dup", { ...old, id: "dup", mac: "aa:bb:cc:dd:ee:02", startedAt: hours(-1) });
    await reconciler.runOnce();
    expect(client.pushed.at(-1)).toEqual([{ mac: "aa:bb:cc:dd:ee:02", ip: "10.10.20.37", downKbps: 10000, upKbps: 5000 }]);
  });

  it("ends expired sessions and leaves them out", async () => {
    const s = await session({ expiresAt: hours(-0.1) });
    await reconciler.runOnce();
    expect((await store.getSession(s.id))?.endReason).toBe("EXPIRED");
    expect(client.pushed.at(-1)).toEqual([]);
  });

  it("ends sessions on a revoked code and on a shared code past its end", async () => {
    const [revoked, shared] = await Promise.all([
      store.createCodes(["AAAA2222"], { kind: "GUEST", planId, createdBy: "fd" }),
      store.createCodes(["BBBB3333"], { kind: "SHARED", planId, createdBy: "fd", validUntil: hours(-0.5) }),
    ]);
    await store.updateCode(revoked[0].id, { revokedAt: hours(-0.1) });
    const a = await session({ codeId: revoked[0].id, method: "CODE" });
    const b = await session({ mac: "aa:bb:cc:dd:ee:02", ip: "10.10.20.38", codeId: shared[0].id, method: "CODE" });
    await reconciler.runOnce();
    expect((await store.getSession(a.id))?.endReason).toBe("CODE_REVOKED");
    expect((await store.getSession(b.id))?.endReason).toBe("EXPIRED");
    expect(client.pushed.at(-1)).toEqual([]);
  });

  it("turns cumulative counters into usage, and never goes negative after a reset", async () => {
    const s = await session();
    const day = localDay(now);
    client.counterRows = [{ mac: MAC, ip: "10.10.20.37", down: 1000, up: 100 }];
    await reconciler.runOnce();
    client.counterRows = [{ mac: MAC, ip: "10.10.20.37", down: 1500, up: 150 }];
    await reconciler.runOnce();
    client.counterRows = [{ mac: MAC, ip: "10.10.20.37", down: 200, up: 20 }];
    await reconciler.runOnce();
    expect(await store.getSession(s.id)).toMatchObject({ bytesDown: 1700, bytesUp: 170, lastDownCounter: 200, lastUpCounter: 20 });
    expect(await store.usage(day, day)).toEqual([{ day, mac: MAC, codeId: "", planId, bytesDown: 1700, bytesUp: 170 }]);
  });

  it("ignores counters for devices without an active session", async () => {
    client.counterRows = [{ mac: "aa:bb:cc:dd:ee:99", ip: "10.10.20.99", down: 5000, up: 5000 }];
    await reconciler.runOnce();
    expect(await store.usage("2000-01-01", "2100-01-01")).toEqual([]);
  });

  it("keeps running when portal-service is down", async () => {
    await session();
    client.failPut = true;
    await expect(reconciler.runOnce()).resolves.toBeUndefined();
    expect(logs.join(" ")).toMatch(/allowlist/i);
    expect(await reconciler.runChecked()).toBe(false);
    client.failPut = false;
    expect(await reconciler.runChecked()).toBe(true);
  });

  it("purges usage older than 90 days once per day", async () => {
    await store.addUsage("2026-09-03", MAC, "", planId, 1, 1);
    await store.addUsage("2026-09-04", MAC, "", planId, 1, 1);
    await reconciler.runOnce();
    expect((await store.usage("2026-01-01", "2026-12-31")).map((u) => u.day)).toEqual(["2026-09-04"]);
  });
});

describe("MemoryWifiStore.startSession", () => {
  it("carries the counter baseline over when a device re-signs in on the same IP", async () => {
    const first = await session();
    await store.updateSession(first.id, { lastDownCounter: 900, lastUpCounter: 90 });
    const second = await session();
    expect(second).toMatchObject({ lastDownCounter: 900, lastUpCounter: 90 });
    const moved = await session({ ip: "10.10.20.40" });
    expect(moved).toMatchObject({ lastDownCounter: 0, lastUpCounter: 0 });
  });

  it("ends another device's session on the same IP, taking over that IP's counter", async () => {
    const old = await session();
    await store.updateSession(old.id, { lastDownCounter: 500, lastUpCounter: 50 });
    const next = await session({ mac: "aa:bb:cc:dd:ee:02" });
    expect((await store.getSession(old.id))?.endReason).toBe("REPLACED");
    expect(next).toMatchObject({ lastDownCounter: 500, lastUpCounter: 50 });
  });
});

it("does not spend the recovery budget on an idle, disconnected portal",async()=>{
  const x=new Experience();
  const run=new WifiReconciler(store,client,log,()=>now,x);
  let calls=0;
  client.putAllowlist=async()=>{calls++;throw new TypeError("no socket")};
  await run.runOnce();
  expect(calls).toBe(1);
  expect(x.report({services:[],conditions:[],skipped:[],recovery:"observe",events:[]}).paths[0].retried).toBe(0);
});

it("still retries an empty list when a previous guest must be disconnected",async()=>{
  const x=new Experience();
  const run=new WifiReconciler(store,client,log,()=>now,x);
  const active=await session();
  await run.runOnce();
  await store.endSession(active.id,"EXPIRED",now);
  let calls=0;
  client.putAllowlist=async entries=>{
    expect(entries).toEqual([]);
    if(++calls===1) throw new TypeError("connection reset");
  };
  expect(await run.runChecked()).toBe(true);
  expect(calls).toBe(2);
});
