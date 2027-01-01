import { castingSample, type Casting, type Measured } from "./casting.js";
import type { Uptime } from "./uptime.js";
import type { Causes } from "./causes.js";
import type { Usage } from "./trends.js";
import { readFileSync } from "node:fs";
import { fleetAgent } from "./transport.js";
import type { Gateway } from "./gateway.js";
import { securitySample } from "../alerts/security.js";
import { projectDirectory } from "./directory.js";
import { storeGrant } from "./licensing.js";
import type { Repair } from "./commands.js";
import { readRecovery } from "./recovery.js";
import { readRoutes } from "./routing.js";
import { StandardsClient } from "./standards-client.js";
import { UpdateClient } from "./update-client.js";
import type { StandardSettings } from "./standards.js";
import { artIds, readWireless, type Wireless } from "./wireless.js";
import { displayReport } from "../tv/delivery.js";
import { mark } from "./editions.js";
import { execute, readPolicy } from "./execute.js";
import { runSite } from "./delegate.js";
import { HubConsole } from "./remote.js";
import type { StaffDevices } from "../staff-devices.js";
import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { Agent, fetch } from "undici";
import type { DeviceManagerTarget } from "../device-routes.js";
import { monitorImages } from "../services.js";
import { receiveWindows } from "./image-report.js";
import { hotelId, report, type Observation, type Report } from "./report.js";

export function reporterConfig(env: NodeJS.ProcessEnv) {
  if (!env.FLEET_URL && !env.FLEET_HOTEL_ID && !env.FLEET_REPORT_KEY) return null;
  const { FLEET_REPORT_KEY: key, FLEET_HOTEL_ID: id } = env;
  const url = new URL(env.FLEET_URL ?? "");
  const mode = env.FLEET_TLS_MODE ?? "prefer";
  if (env.FLEET_DEVICE_TLS_DIR && mode !== "require") throw Error("Appliance identity requires strict TLS");
  if ((mode !== "prefer" && mode !== "require") || (mode === "require" && url.protocol !== "https:"))
    throw Error("Invalid fleet TLS settings");
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    !hotelId.safeParse(id).success ||
    !key ||
    !/^[a-f0-9]{64}$/.test(key)
  )
    throw Error("Invalid fleet settings");
  return { endpoint: url.origin + "/api/fleet/report/" + id, key, mode };
}

export function projectDevices(
  devices: Array<{
    id: string;
    kind: string;
    platform: string;
    roomNumber?: string;
    brand?: string;
    model?: string;
    firmware?: string;
    state: { status: string; lastSeen?: string; lastChecked?: string };
  }>,
  details = false,
) {
  const text = (v?: string) => v?.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 80).trim() || undefined;
  return devices.map((d) => ({
    id: d.id,
    room: d.roomNumber || null,
    kind: d.kind,
    platform: d.platform,
    status: d.state.status,
    checked: d.state.lastChecked ?? null,
    seen: d.state.lastSeen ?? null,
    ...(details && Object.fromEntries((["brand", "model", "firmware"] as const).flatMap((k) => (text(d[k]) ? [[k, text(d[k])]] : [])))),
  }));
}

/** Open alerts for the hub: what and since when. No detail, staff names or notes. */
export async function openAlerts(db: PrismaClient): Promise<NonNullable<Report["alerts"]>> {
  const rows = await db.alert.findMany({
    where: { clearedAt: null },
    orderBy: [{ severity: "asc" }, { openedAt: "desc" }],
    take: 200,
    select: { kind: true, severity: true, title: true, openedAt: true, ackAt: true },
  });
  return rows.map((a) => ({
    kind: a.kind,
    severity: a.severity === "critical" ? "critical" : "warning",
    title: a.title,
    since: a.openedAt.toISOString(),
    acknowledged: !!a.ackAt,
  }));
}

export function startReporter(
  app: FastifyInstance,
  db: PrismaClient,
  dm: DeviceManagerTarget,
  observations: () => Observation[],
  refreshTargets?: () => Promise<void>,
  signals?: () => Report["signals"],
  healing?: { allowed: () => boolean; run: (service: Repair["service"]) => Promise<boolean> },
  outcomes?: () => Report["quality"],
  gateway?: () => Promise<Gateway | undefined>,
  security?: (rules: Omit<StandardSettings, "busy">) => Promise<boolean>,
  usage?: () => Usage | undefined,
  uptime?: () => Promise<Uptime | undefined>,
  causes?: () => Promise<Causes | undefined>,
  update?: (offer?: object) => Promise<unknown>,
  staff?: StaffDevices,
) {
  let config;
  try {
    config = reporterConfig(process.env);
  } catch {
    app.log.error("Fleet reporting disabled. Check the hub origin, hotel ID and report key.");
    return;
  }
  if (!config) return;
  const { endpoint, key, mode } = config;
  const dir = process.env.FLEET_DEVICE_TLS_DIR;
  let transport: Agent | undefined;
  try {
    if (dir) transport = fleetAgent(mode, readFileSync(dir + "/server-ca.pem"), {
      cert: readFileSync(dir + "/fullchain.pem"), key: readFileSync(dir + "/privkey.pem"),
    });
    else if (endpoint.startsWith("https:")) transport = fleetAgent(mode);
  } catch {
    app.log.error("Fleet reporting disabled. Check TLS configuration and appliance certificates.");
    return;
  }
  const signatureHeaders: Record<string, string> = process.env.FLEET_LICENSE_MLDSA_PUBLIC_KEY
    ? { "x-fleet-signature": "pq1" } : {};
  const propertyId = process.env.FLEET_HOTEL_ID!;
  const agent = dm.url ? undefined : new Agent({ connect: { socketPath: dm.socketPath } });
  let stopped = false,
    timer: NodeJS.Timeout,
    failures = 0;
  async function manager<T>(path: string): Promise<T | null> {
    try {
      const res = await fetch(new URL(path, dm.url || "http://localhost"), {
        dispatcher: agent,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }
  async function devices() {
    const rows = await manager<Parameters<typeof projectDevices>[0]>("/devices");
    const parsed = report.shape.devices.safeParse(rows && projectDevices(rows, includeDetails));
    return parsed.success ? parsed.data : null;
  }
  async function setup(): Promise<Report["setup"]> {
    const [tv, tablets] = await Promise.all([
      manager<{ expected: unknown[]; arrivals: { ignored?: boolean }[] }>("/setup"),
      db.roomTablet.count({ where: { setupUntil: { gt: new Date() } } }),
    ]);
    return tv ? { expected: tv.expected.length + tablets, waiting: tv.arrivals.filter((a) => !a.ignored).length } : undefined;
  }
  const enabled = process.env.FLEET_REMOTE_ENABLED === "1";
  let receivedRevision = 0;
  async function receiveLicense(value: string | null) {
    const publicPin = process.env.FLEET_LICENSE_PIN;
    if (!value || !publicPin) return;
    try {
      receivedRevision = await storeGrant(db, propertyId, value, publicPin);
    } catch {
      receivedRevision = 0;
      app.log.error("Site license rejected. Check hotel ID, revision and signing key.");
    }
  }
  let sending = false,
    pollTimer: NodeJS.Timeout;
  // Its own switch, because it reaches everything staff can do at this hotel.
  const console_ = enabled && process.env.FLEET_CONSOLE_ENABLED === "1";
  const request = async (path: string, body: object, ms = 10000) => {
    const res = await fetch(endpoint + path, {
      dispatcher: transport,
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(ms),
      headers: {
        ...(path === "/standards" && { "x-firewall-version": "1" }),
        ...(path === "/next" && console_ && { "x-console": "1" }), ...signatureHeaders, authorization: "Bearer " + key, "content-type": "application/json",
        ...(path === "/next" && process.env.FLEET_LICENSE_PIN && { "x-license-revision": String(receivedRevision) }),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error("Control service unavailable");
    }
    if (path === "/next" && console_ && res.headers.get("x-console") === "1") hubConsole.start();
    if (path === "/next" && res.headers.get("x-staff-device") === "1") void staff?.run().catch((error: unknown) => app.log.warn({ error }, "Staff sign-ins wait for the next check"));
    if (path === "/next") await receiveLicense(res.headers.get("x-fleet-license"));
    return res.status === 204 ? null : res.json();
  };
  const hubConsole = new HubConsole(app, request);
  if (staff && enabled) staff.ask = (body) => request("/staff-device", body);
  // Head office's rules follow the same opt-in as every other change from the hub.
  const standards = enabled && app.wifi ? new StandardsClient({
    wifi: app.wifi,
    load: async () => (await db.siteConfig.findUnique({ where: { id: "fleet-standards" } }))?.payload,
    save: async (payload) => void (await db.siteConfig.upsert({ where: { id: "fleet-standards" }, create: { id: "fleet-standards", payload }, update: { payload } })),
    fetch: () => request("/standards", {}),
    security: async (rules) => (await security?.(rules)) ?? false,
  }) : null;
  // Installing a system is a change from the hub too, so it needs the same opt-in.
  const updates = enabled && update ? new UpdateClient({ device: update, hub: (state) => request("/update", state) }) : null;
  // Remember only artwork verified by this appliance on a successful publish.
  // A restart drops this optimisation. A failed delivery requests fresh bytes next time.
  let knownArt: string[] = [];
  async function poll() {
    try {
      const task = await request("/next", knownArt.length ? { knownArt } : {});
      if (task && !stopped) {
        const result = await execute(db, propertyId, task, async (path, post, actor) => {
          const res = await fetch(new URL(path, dm.url || "http://localhost"), {
            dispatcher: agent,
            redirect: "error",
            signal: AbortSignal.timeout(20000),
            headers: { "x-actor": "fleet:" + actor, ...(post ? { "content-type": "application/json" } : {}) },
            method: post ? "POST" : "GET",
            body: post ? "{}" : undefined,
          });
          if (!res.ok && res.status !== 422) {
            await res.body?.cancel();
            throw Error();
          }
          return res.json();
        }, (request, actor) => runSite(app, request, actor), async job => {
          const sample = signals?.();
          if (!sample || !healing?.allowed() || !!sample.simulated !== job.simulated ||
              Date.now()-sample.checkedAt > 90000 || sample.checkedAt>Date.now()+10000 ||
              !sample.services.some(s=>s.id===job.service && (s.state==="warning" || s.state==="down"))) return false;
          return healing.run(job.service);
        });
        const payload = (task as { payload: { kind: string; changes?: { wifi?: Wireless } } }).payload;
        if (payload.kind === "publish" && payload.changes?.wifi) {
          knownArt = result.state === "completed" ? artIds(payload.changes.wifi) : [];
        }
        if (result.state === "completed" && payload.kind !== "repair") void refreshTargets?.().catch(() => {});
        // Publish the new configuration before waking the operator's dashboard.
        if (!stopped) {
          if (sending) await inFlight;
          if (!stopped) {
            clearTimeout(timer);
            await send();
          }
        }
        await request("/result", result);
      }
    } catch {
      app.log.warn("Fleet action exchange failed. Check connectivity and the action history.");
    } finally {
      if (!stopped) pollTimer = setTimeout(poll, 5000 + Math.random() * 2000).unref();
    }
  }
  let inFlight: Promise<void> | undefined;
  function send() {
    return (inFlight = heartbeat());
  }
  // Older hubs reject unknown fields. Negotiate on the first successful report.
  let includeProfiles=false, includeTimeouts = false, includeChecks = false, includeEngine = false, includeRuleCount = false, includeRelay = false;
  let includeRecovery = false,
    includeHistory = false, includeJourneys = false, includeQuality = false, includeSignals = false, includeCasting = false, allowRepair = false,
    includeImages = false, includeDisplays = false, includeRouting = false, includeSecurity = false, includeProtection = false, includeDirectory = false, includeAlerts = false, includeDetails = false, includeGateway = false, includeUsage = false, includeUptime = false, includeCauses = false, includePlace = false;
  // Two weeks of counts barely move within a minute, so they are read every ten.
  let cast: Casting | undefined;
  async function casts() {
    if (!cast || Date.now() - cast.at > 600000)
      cast = await castingSample(db, Date.now(), await manager<Measured>("/casting/usage?days=15")).catch(() => {
        app.log.warn("Casting use unavailable for this report.");
        return undefined;
      });
    return cast;
  }
  async function heartbeat() {
    let trial = false;
    sending = true;
    try {
      const [rooms, managed, recovery, alerts, directory, security, casting, arriving, gate, worked, wrong, images, where] = await Promise.all([
        db.room.findMany({
          select: {
            id: true,
            publication: true,
            tvs: enabled && includeDisplays ? {
              where: { tokenHash: { not: null } },
              select: { lastSeen: true, resetId: true, pairedAt: true, landingRoomId: true, landingRevision: true, landingSeenAt: true },
            } : false,
            roomNumber: true,
            isActive: true,
            tablet: { select: { lastSeen: true } },
            _count: { select: { requests: { where: { doneAt: null } } } },
          },
        }),
        devices(),
        includeRecovery ? readRecovery() : undefined,
        includeAlerts ? openAlerts(db) : undefined,
        includeDirectory ? projectDirectory(db).catch(() => {
          app.log.warn("Site directory unavailable for this report.");
          return undefined;
        }) : undefined,
        includeSecurity ? securitySample(db, Date.now()).then(s => includeProtection ? s
          : { ...s, blocked: undefined, changed: undefined, suspicious: undefined }) : undefined,
        includeCasting ? casts() : undefined,
        includeDetails ? setup().catch(() => undefined) : undefined,
        includeGateway ? gateway?.().catch(() => undefined) : undefined,
        includeUptime ? uptime?.().catch(() => undefined) : undefined,
        includeCauses ? causes?.().catch(() => undefined) : undefined,
        includeImages ? monitorImages().catch(() => null) : undefined,
        includePlace ? app.localInfo?.place().catch(() => null) : undefined,
      ]);
      const sample = includeSignals ? signals?.() : undefined;
      const journeys=includeJourneys ? app.experience?.fleet(rooms.map(r=>({number:r.roomNumber,active:r.isActive}))) : undefined;
      const history = includeHistory && journeys ? app.experience?.history?.(journeys.at) : undefined;
      if (journeys && !includeProfiles) {
        delete journeys.profile;
        journeys.paths=journeys.paths.map(({holds,...rest})=>rest);
      }
      if (!includeTimeouts) {
        // Do not mutate the monitor snapshot while negotiating with an older hub.
        if (journeys) {
          journeys.paths = journeys.paths.map(({timedOut,...rest})=>rest);
          journeys.events = journeys.events.map(e => e.result === "timedOut" ? {...e, result:"unconfirmed"} : e);
        }
        if (history) history.rows = history.rows.map(({timedOut,...rest})=>rest);
      }
      const ruleCheck = gate?.ruleCheck === "partial" && !includeRuleCount ? "reload" : gate?.ruleCheck;
      const routeReport=includeRouting && enabled ? await readRoutes().catch(()=>undefined) : undefined;
      trial=!!routeReport?.pending?.central;
      const body: Report = {
        version: 1,
        captured: new Date().toISOString(),
        devices: managed,
        security,
        gateway: !gate ? gate : { ...gate,
          relayCheck: includeRelay ? gate.relayCheck : undefined,
          wanCheck: includeChecks ? gate.wanCheck : undefined,
          ruleCheck: includeChecks && (includeEngine || ["clock","stale","missing"].includes(ruleCheck ?? "")) ? ruleCheck : undefined,
        },
        usage: includeUsage ? usage?.() : undefined,
        uptime: worked,
        causes: wrong,
        images,
        directory,
        casting,
        journeys,
        history,
        quality: includeQuality ? outcomes?.() : undefined,
        signals: sample && allowRepair && enabled && healing?.allowed() ? {...sample,repair:true} : sample,
        ...(recovery ? { recovery } : {}),
        ...(alerts ? { alerts } : {}),
        ...(arriving ? { setup: arriving } : {}),
        ...(where ? { place: where } : {}),
        controls: observations(),
        ...(enabled
          ? {
              configuration: {
                routing: routeReport,
                policy: await readPolicy(db),
                // A legacy or invalid Wi-Fi setup must not interrupt device monitoring.
                wifi: await readWireless(db).catch(() => {
                  app.log.warn("Wi-Fi configuration unavailable for fleet publishing.");
                  return undefined;
                }),
                ...(includeDisplays ? { displays: displayReport(rooms, Date.now()) } : {}),
                publishing: rooms.filter((r) => r.isActive).map(mark),
                channels: await db.iptvChannel.findMany({
                  orderBy: { number: "asc" },
                  select: {
                    id: true,
                    number: true,
                    version: true,
                    name: true,
                    kind: true,
                    source: true,
                    backupSource: true,
                    guideId: true,
                    isActive: true,
                  },
                }),
              },
            }
          : {}),
        rooms: rooms.map((r) => ({
          number: r.roomNumber,
          active: r.isActive,
          tablet: r.tablet?.lastSeen?.toISOString() ?? null,
          requests: r._count.requests,
        })),
      };
      if (stopped) return;
      const res = await fetch(endpoint, {
        dispatcher: transport,
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { ...signatureHeaders, authorization: "Bearer " + key, "content-type": "application/json",
          "x-license-revision": String(receivedRevision), ...(standards && { "x-standards": standards.answer }) },
        body: JSON.stringify(report.parse(body)),
      });
      await res.body?.cancel();
      if (res.status === 400) includeImages = includeDisplays = includeProfiles = includeRouting = includeCauses = includeJourneys = includeSecurity = includeProtection = includeQuality = allowRepair = includeDirectory = includeRecovery = includeAlerts = includeSignals = includeCasting = includeDetails = includeGateway = includeUsage = includeUptime = includePlace = false;
      if (res.status !== 204) throw Error();
      includeImages = res.headers.get("x-fleet-images") === "1" && process.env.FLEET_SHARE_IMAGES !== "0";
      receiveWindows(includeImages ? res.headers.get("x-fleet-patches") : null);
      await receiveLicense(res.headers.get("x-fleet-license"));
      await standards?.offered(res.headers.get("x-standards")).catch(() => app.log.warn("Head office's rules could not be saved. Trying again with the next report."));
      await updates?.offered(res.headers.get("x-updates")).catch(() => app.log.warn("The update service or the hub did not answer about updates. Trying again with the next report."));
      allowRepair = res.headers.get("x-fleet-repair") === "1";
      includeDirectory = process.env.FLEET_SHARE_DIRECTORY !== "0" && res.headers.get("x-fleet-directory") === "1";
      includeSecurity = res.headers.get("x-fleet-security") === "1";
      includeRouting = res.headers.get("x-fleet-routing") === "1";
      includeGateway = res.headers.get("x-fleet-gateway") === "1";
      includeUsage = res.headers.get("x-fleet-usage") === "1";
      includeUptime = res.headers.get("x-fleet-uptime") === "1";
      includeCauses = res.headers.get("x-fleet-causes") === "1";
      includePlace = res.headers.get("x-fleet-place") === "1";
      includeProtection = res.headers.get("x-fleet-protection") === "1";
      includeJourneys = res.headers.get("x-fleet-journeys") === "1" && process.env.FLEET_SHARE_JOURNEYS !== "0";
      includeRelay = res.headers.get("x-fleet-relay") === "1";
      includeRuleCount = res.headers.get("x-fleet-rule-count") === "1";
      includeEngine = res.headers.get("x-fleet-engine") === "1";
      includeChecks = res.headers.get("x-fleet-checks") === "1";
      includeProfiles=res.headers.get("x-fleet-profiles")==="1";
      includeTimeouts = res.headers.get("x-fleet-timeouts") === "1";
      includeHistory = res.headers.get("x-fleet-history") === "1";
      includeCasting = res.headers.get("x-fleet-casting") === "1";
      includeQuality = res.headers.get("x-fleet-quality") === "1";
      includeSignals = res.headers.get("x-fleet-health") === "1";
      includeRecovery = res.headers.get("x-fleet-recovery") === "1";
      includeAlerts = res.headers.get("x-fleet-alerts") === "1";
      includeDisplays = res.headers.get("x-fleet-displays") === "1";
      includeDetails = res.headers.get("x-fleet-details") === "1";
      if (failures) app.log.info("Fleet reporting restored");
      failures = 0;
    } catch {
      failures++;
      app.log.warn("Fleet heartbeat failed. Check connectivity, clock, inventory and enrollment.");
    } finally {
      sending = false;
      const delay = trial && !failures ? 10000 : Math.min(300000, 60000 * 2 ** Math.min(3, failures));
      if (!stopped) timer = setTimeout(send, delay * (0.9 + Math.random() * 0.2)).unref();
    }
  }
  app.addHook("onReady", async () => {
    await standards?.start().catch(() => app.log.warn("Head office's rules could not be applied yet."));
    if (enabled) pollTimer = setTimeout(poll, 1000).unref();
    timer = setTimeout(send, Math.random() * 10000).unref();
  });
  app.addHook("onClose", async () => {
    stopped = true;
    hubConsole.close();
    clearTimeout(timer);
    clearTimeout(pollTimer);
    await agent?.close();
    await transport?.close();
  });
}
