import { changeContent } from "./content-write.js";
import { registerCapacityPlan } from "./capacity-plan.js";
import { guardCastTests, safeToTest, currentReceivers, sharedTestFailures } from "./cast-safety.js";
import { registerGuideSync, manualGuide } from "./iptv/guide-sync.js";
import { observePages, diagnosePages, diagnoseChannels } from "./alerts/guest-diagnostics.js";
import { registerControllerRecovery } from "./controller-recovery.js";
import { startReporter } from "./fleet/reporter.js";
import { gateway as gatewayReading, gatewayStatus } from "./alerts/gateway.js";
import { gatewaySample } from "./fleet/gateway.js";
import { gatewayRequest } from "./network-config-client.js";
import { hostService } from "./host-service.js";
import { registerTablets } from "./tablets.js";
import { registerTvPairing } from "./guest-services/pairing.js";
import { registerHospitality } from "./guest-services/hospitality.js";
import { registerExpress } from "./guest-services/express.js";
import { registerTvRoom } from "./guest-services/room-state.js";
import { registerGuestTexts } from "./guest-services/guest-texts.js";
import { registerRoomPhone } from "./guest-services/room-phone.js";
import { registerPhones } from "./guest-services/phones.js";
import { registerGuestStaffRoutes } from "./guest-services/staff-routes.js";
import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { allowedOrigin } from "./cors-origin.js";
import { registerProtection, registerShield } from "./shield.js";
import { signingKey } from "./signing-key.js";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { registerGuestCare } from "./alerts/guest-care.js";
import { Experience } from "./alerts/experience.js";
import { registerMonitor } from "./alerts/monitor.js";
import { collect } from "./alerts/checks.js";
import { registerAlertEmail } from "./alerts/email.js";
import { GuestIsolation } from "./guest-isolation.js";
import { registerCastPairing } from "./cast-pairing.js";
import { website } from "./hotel-website.js";
import os from "node:os";
import {castProgram,castProgramKey,readCastProgram} from "./cast-program.js";
import {registerCastingInsights} from "./casting-insights.js";
import { prisma } from "./db.js";
import { jsonOrNull } from "./prisma-json.js";
import { requirePermission } from "./auth.js";
import { readHistory, readStatus, registerBackupStatus } from "./backup-status.js";
import { observe, JourneyMeter } from "./alerts/quality.js";
import { registerAudit } from "./audit.js";
import { registerUserRoutes } from "./user-routes.js";
import { ensureBootstrapAdmin, PrismaUserStore } from "./users.js";
import { registerAssets } from "./assets.js";
import { stillFirst } from "./first-password.js";
import { registerKnownDevices } from "./known-devices.js";
import { gatewayOrder, registerNetworkRoutes } from "./network-routes.js";
import { registerChangeWatch, type ChangeHands, type GuestReport } from "./change-watch.js";
import { startCastFollow } from "./cast-follow.js";
import { registerLogExport } from "./log-export.js";
import { registerSecurityRoutes } from "./security-routes.js";
import { registerApplianceRoutes } from "./appliance-routes.js";
import { registerOsShell } from "./os-shell.js";
import { deviceManager, registerDeviceRoutes } from "./device-routes.js";
import { registerCastCare } from "./cast-care.js";
import { registerCastTests } from "./cast-tests.js";
import { castMedia } from "./cast-media.js";
import { registerCastPage } from "./cast-page.js";
import { registerRecordKeeping } from "./record-keeping.js";
import { registerRoomReady } from "./room-ready.js";
import { registerRouterCare, type Servers } from "./router-care.js";
import { busyLevels, dayOf, lineSpeed, pastLine, registerCapacity, type Reading as Fill } from "./capacity.js";
import { registerSocketHours } from "./socket-hours.js";
import { gatewayVlans, registerPathCare, type Paths } from "./path-care.js";
import { registerReview, securityReview } from "./review.js";
import { SignIns } from "./sign-ins.js";
import { occupied } from "./guest-services/occupied.js";
import { registerChannelCare, sendersOf } from "./iptv/care.js";
import { registerDeviceTasks } from "./device-tasks.js";
import { registerFloorPlans } from "./floor-plans.js";
import { registerHotelTime, useHotelTime } from "./hotel-time.js";
import { registerBrief } from "./operations-brief.js";
import { registerAutoShare, type LineDay } from "./auto-share.js";
import { registerTrends, STEP } from "./trends.js";
import { registerOpening } from "./opening.js";
import { registerRating } from "./rating.js";
import { registerEvents } from "./events.js";
import { registerInvestigate, type Sources } from "./investigate-routes.js";
import { registerTrafficHistory } from "./traffic-history.js";
import { registerAutomation } from "./automation.js";
import { tvsOff, tvsOn, type RoomDevice } from "./tvs-off.js";
import { alarmTvs } from "./guest-services/alarm-tvs.js";
import { securitySample } from "./alerts/security.js";
import { hotelReadings } from "./hotel-readings.js";
import { readAvailability, registerAvailability, type EquipmentDays } from "./availability.js";
import { uptimeSample, type Uptime } from "./fleet/uptime.js";
import { registerReports } from "./reports.js";
import { registerMeetings } from "./meetings.js";
import { registerMeetingCasting } from "./meeting-casting.js";
import { registerEmergency } from "./emergency.js";
import { registerScreens, showMedia } from "./screens.js";
import { registerGuestMessages } from "./guest-services/messages.js";
import { registerBill } from "./guest-services/bill.js";
import { registerOrders } from "./guest-services/orders.js";
import { registerKitchen } from "./guest-services/kitchen.js";
import { registerTill } from "./guest-services/till.js";
import { registerHousekeeping } from "./guest-services/housekeeping.js";
import { registerBookings } from "./guest-services/bookings.js";
import { registerKept } from "./guest-services/kept-items.js";
import { registerStayMessages } from "./guest-services/stay-messages.js";
import { HttpPortalClient } from "./portal-client.js";
import { endRoomStay, portalSettings, registerPortalRoutes } from "./portal-routes.js";
import { registerConnectivity } from "./connectivity.js";
import { registerServices } from "./services.js";
import { registerWifiRoutes } from "./wifi-routes.js";
import { registerRoomWifi } from "./room-wifi.js";
import { registerStaffDevices } from "./staff-devices.js";
import { TvStandby } from "./guest-services/tv-standby.js";
import { registerAreaRoutes } from "./area-routes.js";
import { registerTextCodes } from "./text-codes.js";
import { ChargePoster } from "./charges.js";
import { adoptDesigns } from "./portal-networks.js";
import { WifiReconciler } from "./wifi-reconcile.js";
import { PrismaWifiStore } from "./wifi-store.js";
import { PrismaTvStore } from "./tv/store.js";
import { registerTvRoutes, seedIfEmpty } from "./tv/routes.js";
import { registerCampaigns } from "./campaigns.js";
import { registerLocalInfoRoutes } from "./local-info/routes.js";
import { LocalInfo, PrismaLocalInfoStore } from "./local-info/service.js";
import { loadAirports } from "./local-info/airports.js";
import { zodMessage } from "./zod-message.js";
import { registerErrorHandler } from "./error-handler.js";
import { randomInt } from "node:crypto";
import { instructionSchema } from "./instruction-schema.js";
import { HttpPmsClient } from "./pms/client.js";
import { wirePms } from "./pms/routes.js";
import { staffGuestFields } from "./pms/settings.js";
import { PrismaPmsStore } from "./pms/store.js";
import { z } from "zod";
import { mkdirSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { PrismaMediaStore } from "./media/store.js";
import { Uploads } from "./media/uploads.js";
import { registerMediaRoutes } from "./media/routes.js";
import { dbTargets, ProbeHealth } from "./iptv/health.js";
import { HlsClient } from "./iptv/hls-client.js";
import { registerIptvRoutes } from "./iptv/routes.js";
import { registerIptvSettings } from "./iptv/settings.js";
import { registerIptvGuide } from "./iptv/guide.js";
import { registerIptvPlayback, IptvPlaybackDiagnostics } from "./iptv/playback.js";
import { registerIptvExport } from "./iptv/export.js";
import { registerChannelPackages } from "./iptv/packages.js";
import { filmFiles, registerFilms } from "./films.js";
import { ChannelViewing, registerChannelViewing } from "./iptv/viewing.js";
import { registerHeadend } from "./iptv/headend.js";
import { registerIptvHls } from "./iptv/hls-routes.js";

const app = Fastify({ logger: true });
const port = Number(process.env.BACKEND_PORT ?? 4000);
const pairingCodeTtlSeconds = Number(
  process.env.PAIRING_CODE_TTL_SECONDS ?? 300,
);
const sessionTtlMinutes = Number(process.env.SESSION_TTL_MINUTES ?? 720);
const { secret: jwtSecret, weak: weakKey } = signingKey();
if (weakKey) app.log.warn("JWT_SECRET is missing, short or still the example value. Set a random one of at least 32 characters.");
// Only used to create the first Administrator when there are no accounts yet.
const adminUsername = process.env.ADMIN_USERNAME ?? "admin";
const adminPassword = process.env.ADMIN_PASSWORD ?? "";
const commissioningHash = process.env.ADMIN_SCRYPT ?? "";
const appliance = process.env.CASTING_MONITOR_REQUIRED === "1";
if ((commissioningHash || process.env.FLEET_RECOVERY_PUBLIC_KEY) && (process.env.JWT_SECRET ?? "").length < 32) {
  throw Error("Commissioning and controller recovery require a unique JWT_SECRET of at least 32 characters.");
}
const cleanupIntervalSeconds = Number(
  process.env.SESSION_CLEANUP_INTERVAL_SECONDS ?? 60,
);
const castingProxyUrl =
  process.env.CASTING_PROXY_URL ?? "http://casting-proxy:4100";
const proxySharedSecret = process.env.PROXY_SHARED_SECRET ?? "proxy-secret";
const networkConfigSocketPath =
  process.env.NETWORK_CONFIG_SOCKET_PATH ?? "/tmp/network-config-service/network-config.sock";
const deviceManagerSocketPath =
  process.env.DEVICE_MANAGER_SOCKET_PATH ?? "/tmp/device-manager/device-manager.sock";
const deviceManagerUrl = process.env.DEVICE_MANAGER_URL || undefined;
const portalServiceSocketPath = process.env.PORTAL_SERVICE_SOCKET_PATH ?? "/run/portal-service/portal.sock";
const portalServiceUrl = process.env.PORTAL_SERVICE_URL || undefined;
const pmsServiceSocketPath = process.env.PMS_SERVICE_SOCKET_PATH ?? "/run/pms-service/pms.sock";
const pmsServiceUrl = process.env.PMS_SERVICE_URL || undefined;
const securityService = { socketPath: process.env.SECURITY_SERVICE_SOCKET_PATH ?? "/run/security-service/security.sock", url: process.env.SECURITY_SERVICE_URL || undefined };
const headendService = { socketPath: process.env.HEADEND_SOCKET_PATH ?? "/run/headend-service/headend.sock", url: process.env.HEADEND_SERVICE_URL || undefined };
const deviceStatus = { socketPath: process.env.DEVICE_STATUS_SOCKET_PATH ?? "/run/device-status/status.sock", url: process.env.DEVICE_STATUS_URL || undefined };

const roomCreateSchema = z.object({
  roomNumber: z.string().trim().min(1).max(64).regex(/^[^/\\?#\x00-\x1f]+$/, "Use a room number without URL separators."),
  chromecastIp: z.union([z.ipv4(), z.ipv6()], "Invalid ip"),
  brandTheme: z.string().optional(),
});

function generatePairingCode(): string {
  return String(randomInt(1000, 10000));
}

async function rotateCodeByRoomNumber(roomNumber: string, reset = false) {
  const current = await prisma.room.findUniqueOrThrow({ where: { roomNumber }, select: { pairingCode: true } });
  let code = generatePairingCode();
  while (code === current.pairingCode) code = generatePairingCode();
  const pairingCodeUntil = new Date(Date.now() + pairingCodeTtlSeconds * 1000);
  return prisma.room.update({
    where: { roomNumber },
    data: {
      pairingCode: code, pairingCodeUntil,
      ...(reset && { castSessions: { updateMany: {
        where: { status: "ACTIVE" }, data: { status: "TERMINATED", endedAt: new Date() },
      } } }),
    },
  });
}

app.register(cors, () => (req: FastifyRequest, done: (error: Error | null, options: { origin: boolean }) => void) => done(null, { origin: allowedOrigin(req) }));
app.register(sensible);
registerErrorHandler(app);
app.register(jwt, { secret: jwtSecret });
app.decorate("users", new PrismaUserStore(prisma));
app.decorate("wifi", new PrismaWifiStore(prisma));
app.decorate("tv", new PrismaTvStore(prisma));
app.decorate("portal", new HttpPortalClient({ socketPath: portalServiceSocketPath, url: portalServiceUrl }));
const experience = new Experience(Date.now,
  () => process.env.GUEST_RETRY_DISABLED !== "1" && (!appliance || monitor.repairsAllowed()),
  (path, result) => {
    app.log.info({ path, result }, "Guest service retry");
    void prisma.auditEvent.create({ data: { username: "aurora-monitor", method: "AUTO",
      route: "guest-retry/" + path, target: result, status: result === "attempt" ? 202 : result === "restored" ? 200 : 503 } })
      .catch(() => app.log.warn("Could not persist guest retry audit"));
  }, (process.env.CAST_APP_REPORT_TOKEN?.length ?? 0) >= 32, process.env.GUEST_RECOVERY_PROFILE);
app.decorate("experience", experience);
app.decorate("reconciler", new WifiReconciler(app.wifi, app.portal, app.log, undefined, experience));
let guestChecks: NodeJS.Timeout | undefined;
app.addHook("onReady",async()=>{
  guestChecks=setInterval(()=>{
    void experience.recoverSilent(app.reconciler.syncing ? undefined : () => app.reconciler.runChecked())
      .catch(()=>app.log.warn("Guest confirmation check failed"));
  },5000).unref();
});
app.addHook("onClose",async()=>clearInterval(guestChecks));
wirePms(app, {
  client: new HttpPmsClient({ socketPath: pmsServiceSocketPath, url: pmsServiceUrl }),
  store: new PrismaPmsStore(prisma),
  rotatePairing: async (room) => void (await rotateCodeByRoomNumber(room)),
});
const hostSecurity = hostService(app, securityService, "");
/** Tells the security engine about a device that attacks this system. It knows the device behind the address, and may cut it off. */
const attacked = (ip: string, kind: "probe" | "staff" | "codes" | "feed") => hostSecurity.call("/told", "POST", { ip, kind });
const tellAttack = (ip: string, kind: "probe" | "staff" | "codes") => void attacked(ip, kind).catch(() => app.log.warn({ kind }, "The security service was not told about an attack"));
registerShield(app, { property: true, consoleOnly: appliance, tell: tellAttack });
registerAudit(app);
registerProtection(app, prisma);
const journeys = new JourneyMeter();
observe(app,journeys);
const pageMeter = new JourneyMeter();
const sessionMeter = new JourneyMeter();
observePages(app, pageMeter, sessionMeter);
const signIns = new SignIns(prisma, () => app.users.list());
registerUserRoutes(app, { signIns });
signIns.register(app);
registerControllerRecovery(app, prisma);

app.get("/", async () => ({
  name: "casting-platform-api",
  health: "/health",
  docs: "Use /api/* routes; POST /api/auth/login for admin token.",
}));

app.get("/health", async () => ({ ok: true }));

app.post("/api/rooms", { preHandler: requirePermission("guests.manage") }, async (req, reply) => {
  const parsed = roomCreateSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  try {
    const room = await prisma.room.create({
      data: {
        ...parsed.data,
        pairingCode: generatePairingCode(),
        pairingCodeUntil: new Date(Date.now() + pairingCodeTtlSeconds * 1000),
      },
    });
    return reply.code(201).send(room);
  } catch (error) {
    if ((error as { code?: string }).code === "P2002")
      return reply.conflict("This room already exists. Open the existing room to make changes.");
    throw error;
  }
});

app.get("/api/rooms", { preHandler: requirePermission("guests.manage") }, async () =>
  prisma.room.findMany({ orderBy: { roomNumber: "asc" } }),
);

const roomGuestUpdateSchema = z.object({
  guestDisplayName: z.string().nullable(),
});

/** Admin: set guest name on check-in; send null or "" to clear on checkout */
app.put(
  "/api/rooms/:roomNumber/guest",
  { preHandler: requirePermission("guests.manage") },
  async (req, reply) => {
    const roomNumber = (req.params as { roomNumber: string }).roomNumber;
    const parsed = roomGuestUpdateSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    const existing = await prisma.room.findUnique({ where: { roomNumber } });
    if (!existing) return reply.notFound("Room not found");

    const nextName =
      parsed.data.guestDisplayName === null ||
      parsed.data.guestDisplayName === ""
        ? null
        : parsed.data.guestDisplayName.trim();

    const updated = await prisma.room.update({
      where: { roomNumber },
      data: staffGuestFields(nextName, existing.guestDisplayName),
    });
    // A new name or a checkout ends the last guest's room Wi-Fi.
    if ((existing.guestDisplayName ?? null) !== nextName) await endRoomStay(app, roomNumber);

    return {
      roomNumber: updated.roomNumber,
      guestDisplayName: updated.guestDisplayName,
      checkedIn: Boolean(updated.guestDisplayName?.trim()),
    };
  },
);

registerCastingInsights(app,prisma);
const meetingRooms = registerMeetingCasting(app, prisma);
const isolation = new GuestIsolation(app, prisma);
app.decorate("isolation", isolation);
registerCastPairing(app, prisma, { sessionTtlMinutes, castingProxyUrl, proxySharedSecret, rotateCodeByRoomNumber, gate: meetingRooms.gate, tell: tellAttack });

app.post(
  "/api/rooms/:roomNumber/end-session",
  { preHandler: requirePermission("guests.manage") },
  async (req, reply) => {
    const roomNumber = (req.params as { roomNumber: string }).roomNumber;
    const room = await prisma.room.findUnique({ where: { roomNumber } });
    if (!room) return reply.notFound("Room not found");

    // The code and active sessions must change in one transaction.
    const rotated = await rotateCodeByRoomNumber(roomNumber, true);
    return {
      message: "Room session reset",
      roomNumber,
      newPairingCode: rotated.pairingCode,
      expiresAt: rotated.pairingCodeUntil,
    };
  },
);

app.get("/api/ops/active-sessions", { preHandler: requirePermission("system.view") }, async () => {
  const sessions = await prisma.castSession.findMany({
    where: { status: "ACTIVE", expiresAt: { gt: new Date() } },
    include: { room: true },
    orderBy: { expiresAt: "asc" },
  });

  return sessions.map((session) => ({
    guestSessionId: session.guestSessionId,
    guestDeviceId: session.guestDeviceId,
    roomNumber: session.room.roomNumber,
    chromecastIp: session.room.chromecastIp,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
  }));
});

const siteConfigPayloadSchema = z
  .object({
    // Reject stale clients explicitly. Gateway changes require network.manage
    // and must go through the reviewed configuration workflow.
    managementNetwork: z.never().optional(),
    iptvNetwork: z.never().optional(),
    hotspot: z
      .object({
        portalTitle: z.string().optional(),
        welcomeText: z.string().optional(),
      })
      .optional(),
    tvInventory: z
      .array(
        z.object({
          vendor: z.string(),
          modelCode: z.string(),
          cloneZipName: z.string().optional(),
          firmwareNote: z.string().optional(),
        }),
      )
      .optional(),
    modules: z.record(z.string(), z.boolean()).optional(),
  })
  .passthrough();

registerBackupStatus(app, process.env.CASTING_BACKUP_STATUS_PATH);

app.get("/api/ops/system-info", { preHandler: requirePermission("system.view") }, async () => {
  const mem = process.memoryUsage();
  const [roomCount, activeCastSessions, guestRoomsNamed] = await Promise.all([
    prisma.room.count(),
    prisma.castSession.count({
      where: { status: "ACTIVE", expiresAt: { gt: new Date() } },
    }),
    prisma.room.count({ where: { guestDisplayName: { not: null } } }),
  ]);

  return {
    release: "casting-platform-api",
    process: {
      uptimeSeconds: Math.floor(process.uptime()),
      node: process.version,
      pid: process.pid,
    },
    host: {
      platform: process.platform,
      hostname: os.hostname(),
      loadAvg: os.loadavg(),
      memory: {
        totalBytes: os.totalmem(),
        freeBytes: os.freemem(),
      },
    },
    runtimeMemory: {
      rss: mem.rss,
      heapUsed: mem.heapUsed,
      heapTotal: mem.heapTotal,
    },
    hotelData: {
      roomCount,
      activeCastSessions,
      roomsWithGuestName: guestRoomsNamed,
    },
    castingProxyConfiguredUrl: castingProxyUrl,
  };
});

app.get("/api/admin/site-config", { preHandler: requirePermission("config.manage") }, async () => {
  const row = await prisma.siteConfig.findUnique({ where: { id: "default" } });
  return { payload: row?.payload ?? {} };
});

app.put("/api/admin/site-config", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
  const body = req.body as unknown;
  const parsed = siteConfigPayloadSchema.safeParse(body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  const row = await prisma.siteConfig.upsert({
    where: { id: "default" },
    create: { id: "default", payload: parsed.data as object },
    update: { payload: parsed.data as object },
  });
  return { payload: row.payload };
});

registerNetworkRoutes(app, networkConfigSocketPath);
registerCapacityPlan(app, prisma);
registerKnownDevices(app, prisma);
const assets = registerAssets(app, prisma);
const rawDevices = deviceManager(app, { socketPath: deviceManagerSocketPath, url: deviceManagerUrl });
const deviceManagerCall = guardCastTests(prisma, rawDevices);
registerDeviceRoutes(app, deviceManagerCall);
// Every casting test passes here, so a failed one is looked after whoever started it.
const callDevices: typeof deviceManagerCall = async (method, path, ...rest) => {
  const answer = await deviceManagerCall(method, path, ...rest), tested = method === "POST" && answer.status === 200 && /^casting\/test\/([^/?]+)$/.exec(path);
  if (tested) void castResult(decodeURIComponent(tested[1]), answer.body as { ok: boolean; step: string | null }).catch((error: unknown) => app.log.warn({ error }, "A casting test result was not looked after"));
  return answer;
};
const casting = async (id: string) => ((await answered(deviceManagerCall("GET", "casting/quality"))) as { devices: { id: string; room: string | null; casting: boolean }[] }).devices.find((d) => d.id === id);
const castCare = registerCastCare(app, prisma, {
  restart: (id) => restartDevice(id),
  test: async (id) => (await answered(deviceManagerCall("POST", `casting/test/${encodeURIComponent(id)}`, {}, "repair"))) as { ok: boolean; step: string | null },
  networkHold: async (step) => {
    const {devices,at} = await currentReceivers(rawDevices,Date.now);
    const issue = sharedTestFailures(devices,at).find(x=>x.step===step);
    if(issue) return "Automatic restart paused. "+issue.rooms.length+" rooms failed at the same stage. "+issue.hint;
    const reading = gatewayReading.parse(await askGateway());
    const status = gatewayStatus(reading, Date.now());
    return status.state === "down" || status.state === "unknown"
      ? "Automatic restart paused. " + status.detail : null;
  },
  empty: async (roomNumber, id) => (await safeToTest(prisma,rawDevices,id,roomNumber).catch(()=>"unavailable"))===null,
});
const castResult = async (id: string, result: { ok: boolean; step: string | null }) => castCare.heard(id, (await casting(id))?.room ?? null, result);
const deviceTasks = registerDeviceTasks(app, prisma, callDevices);
registerCastTests(app, prisma, callDevices).start();
app.decorate("castEnded", async (room: string) => {
  const { status } = await callDevices("POST", "casting/ended", { room });
  if (status !== 200) throw new Error("device-manager answered " + status);
});
registerSecurityRoutes(app, securityService);
registerApplianceRoutes(app, deviceStatus);
registerOsShell(app, { socketPath: process.env.OS_SHELL_SOCKET_PATH ?? "/run/os-shell/shell.sock" });
registerTextCodes(app, prisma);
registerPortalRoutes(app, prisma);
registerWifiRoutes(app, networkConfigSocketPath);
registerAreaRoutes(app, networkConfigSocketPath);
const roomWifi = registerRoomWifi(app, async () => { const { status, body } = await callDevices("GET", "devices"); if (status !== 200) throw new Error("device-manager answered " + status); return body as { mac?: string | null }[]; });
app.reconciler.after = () => roomWifi.sync();
roomWifi.start();
const staffDevices = registerStaffDevices(app, roomWifi);
registerConnectivity(app, prisma);
registerServices(app);
registerTvRoutes(app, prisma);
app.decorate("localInfo", new LocalInfo(new PrismaLocalInfoStore(prisma), fetch, loadAirports()));
registerLocalInfoRoutes(app);
registerHotelTime(app, prisma);
registerFloorPlans(app, prisma);
registerScreens(app, prisma);
registerEmergency(app, prisma);
registerMeetings(app, prisma, async () => ((await askGateway("/lines")) as { lines: { tests: { down: number | null }[] }[] }).lines, undefined, () => meetingRooms.sync());
const currency = async () => (await portalSettings(app)).currency;
const money = async () => {
  const [{ adapter }, code] = await Promise.all([app.pmsStore.settings(), currency()]);
  return { currency: code, posts: adapter === "fias" || adapter === "ohip" };
};
const roomDevices = registerTablets(app, prisma, money, (room) => phones.forRoom(room));
registerTvPairing(app, prisma);
registerHospitality(app, prisma);
const expressBills = registerExpress(app, prisma, currency);
const standby = new TvStandby();
standby.register(app, prisma);
registerTvRoom(app, prisma, money, async (room) => ((await roomWifi.settings()).tv ? roomWifi.forRoom(room) : null), expressBills.forTv, standby);
registerGuestStaffRoutes(app, prisma);
const phones = registerPhones(app, prisma);
registerRoomPhone(app, prisma, money);
registerGuestMessages(app, prisma);
const till = registerTill(app, prisma);
till.start();
registerOrders(app, prisma, money, till.bills);
const kitchen = registerKitchen(app, prisma);
kitchen.start();
// Null when the hotel doesn't have its property system told.
registerHousekeeping(app, prisma, money, async (s) => { const c = await app.pmsStore.settings(); return (c.adapter === "fias" || c.adapter === "ohip") && c.roomStatus ? app.pmsClient.roomStatus(s) : null; }).start();
registerBill(app, prisma, currency);
registerStayMessages(app, prisma);
registerBookings(app, prisma);
registerKept(app, prisma);
registerGuestTexts(app, prisma);

const MEDIA_DIR = process.env.MEDIA_DIR ?? "/data/media";
mkdirSync(join(MEDIA_DIR, ".uploads"), { recursive: true });
app.decorate("media", new PrismaMediaStore(prisma));
app.decorate("uploads", new Uploads(MEDIA_DIR));
registerMediaRoutes(app, { dir: MEDIA_DIR, castSlides: async ()=>(await readCastProgram(prisma)).slides, screens: () => showMedia(prisma), films: () => filmFiles(prisma) });
const iptvHealth = new ProbeHealth({
  socketPath: process.env.IPTV_PROBE_SOCKET_PATH ?? "/run/iptv-probe/probe.sock",
  url: process.env.IPTV_PROBE_URL || undefined,
  loadTargets: dbTargets(prisma),
});
const hlsClient = new HlsClient({
  socketPath: process.env.IPTV_HLS_SOCKET_PATH ?? "/run/iptv-hls/hls.sock",
  url: process.env.IPTV_HLS_URL || undefined,
  senders: () => sendersOf(prisma),
});
const channelCare = registerChannelCare(app, prisma, iptvHealth, (ip) => attacked(ip, "feed").then(({ status }) => { if (status !== 200 && status !== 404) throw new Error("security-service answered " + status); }));
/** What device-manager did, or its own words for why not. */
const socketOrder = async <T,>(path: string, body: object) => {
  const { status, body: answer } = await callDevices("POST", "equipment/" + path, body, "automation");
  if (status !== 200) throw new Error((answer as { message?: string } | null)?.message ?? "The device service did not answer.");
  return answer as T;
};
const routerCare = registerRouterCare(app, prisma, {
  servers: async () => ((await askGateway("/guest-check")) as { report: { servers?: Servers | null } | null }).report?.servers ?? null,
  where: async (mac) => (await askDevices<Record<string, { name: string; port: string; label: string }>>("equipment/where?mac=" + mac))[mac.toUpperCase()] ?? null,
  close: (mac, careful) => socketOrder("close", { mac, careful }),
  reopen: (mac) => socketOrder("reopen", { mac }),
  closed: async () => (await askDevices<{ closed: { mac: string }[] }>("equipment")).closed,
});
const vlans = async () => gatewayVlans(((await askGateway()) as { config: { ports: Parameters<typeof gatewayVlans>[0] } }).config.ports);
const socketHours = registerSocketHours(app, prisma, (off) => socketOrder("rest", { off }));
const pathCare = registerPathCare(app, prisma, {
  read: async () => socketOrder<Paths>("carries", { networks: await vlans() }),
  add: async (id, careful) => socketOrder("carry", { networks: await vlans(), id, careful }),
  drop: (id) => socketOrder("uncarry", { id }),
});
const autoShare = registerAutoShare(app, prisma, {
  lines: async () => ((await askGateway("/lines")) as { lines: LineDay[] }).lines,
  name: async (id) => ((await askGateway()) as { config: { ports: { portId: string; name?: string }[] } }).config.ports.find((p) => p.portId === id)?.name || "Internet line " + id.replace("port", ""),
  changed: () => app.reconciler.kick(),
});
const changeWatch = registerChangeWatch(app, prisma, {
  gateway: async () => (await askGateway()) as Awaited<ReturnType<ChangeHands["gateway"]>>,
  versions: async () => (await askGateway("/versions")) as Awaited<ReturnType<ChangeHands["versions"]>>,
  plan: async (id) => { const { status, body } = await gatewayRequest(networkConfigSocketPath, { id }, "/version"); return status === 200 ? (body as { plan: unknown }).plan : null; },
  order: (command) => gatewayOrder(app, networkConfigSocketPath, command),
  guests: async () => { const last = ((await askGateway("/guest-check")) as { report: { last: { at: number; read: boolean; networks: NonNullable<GuestReport>["networks"] } | null } | null }).report?.last; return last?.read ? last : null; },
  test: () => gatewayRequest(networkConfigSocketPath, {}, "/guest-check"),
  casts: async () => (await askDevices<Box[]>("devices")).filter((d) => (d.platform === "chromecast" || d.castBuiltIn) && ["online", "degraded"].includes(d.state.status)).length,
});
const readLines = async () => ((await askGateway("/lines")) as { lines: LineDay[] }).lines;
const capacity = registerCapacity(app, prisma, {
  read: async () => (await Promise.allSettled<Fill[]>([
    (async () => {
      const [lines, { config }] = await Promise.all([readLines(), askGateway() as Promise<{ config: { ports: { portId: string; name?: string }[] } }>]);
      return lines.flatMap((l) => { const name = config.ports.find((p) => p.portId === l.id)?.name || "Internet line " + l.id.replace("port", ""), speed = { down: lineSpeed(l, "down"), up: lineSpeed(l, "up") };
        return busyLevels(l, dayOf).flatMap((d) => (["down", "up"] as const).map((way): Fill => ({ key: `line/${l.id}/${way}`, kind: "line", name: `${name}, ${way === "down" ? "download" : "upload"}`, unit: "Mbps", value: d[way], limit: speed[way], day: d.day }))); });
    })(),
    (async () => (((await askGateway("/guest-check")) as { report: { last: { networks: { id: string; name: string; checks: { id: string; used?: number; total?: number }[] }[] } | null } | null }).report?.last?.networks ?? []).flatMap((n) => { const s = n.checks.find((c) => c.id === "space");
      return s?.total ? [{ key: "addresses/" + n.id, kind: "addresses", name: `Addresses on ${n.name}`, unit: "addresses", value: s.used ?? 0, limit: s.total } satisfies Fill] : []; }))(),
    (async () => { const s = await statfs(MEDIA_DIR), gb = (blocks: number) => Math.round((blocks * s.bsize) / 1e8) / 10; return [{ key: "storage", kind: "storage", name: "Storage of this device", unit: "GB", value: gb(s.blocks - s.bfree), limit: gb(s.blocks - s.bfree + s.bavail) } satisfies Fill]; })(),
    (async () => (await askDevices<{ items: { id: string; name: string; power: { unit: number; budget: number; used: number }[] }[] }>("equipment")).items.flatMap((i) => i.power.map((p): Fill => ({ key: `power/${i.id}/${p.unit}`, kind: "power", name: `Power for devices on ${i.name}`, unit: "W", value: p.used, limit: p.budget }))))(),
  ])).flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
  // The hotel's own readings are of all lines together, so they only fit a hotel with one.
  past: async (key) => { const [what, , way] = key.split("/"); return what === "line" && (await readLines()).length === 1 ? pastLine(prisma, way as "down" | "up", Intl.DateTimeFormat().resolvedOptions().timeZone, Date.now()) : []; },
});
const review = registerReview(app, [
  securityReview((path, method, body) => hostSecurity.call(path, method, body), async () => {
    const [named, devices] = await Promise.all([prisma.knownDevice.findMany(), callDevices("GET", "devices").then(({ body }) => (Array.isArray(body) ? body as { mac?: string; name: string }[] : []), () => [])]);
    return new Map([...devices.flatMap((d) => (d.mac ? [[d.mac.toLowerCase(), d.name] as const] : [])), ...named.map((d) => [d.mac.toLowerCase(), d.name] as const)]);
  }),
  signIns.review(), castCare.review, channelCare.review, routerCare.review, pathCare.review, autoShare.review, capacity.review, changeWatch.review, assets.review, kitchen.review, till.review, roomWifi.review,
]);
const alertEmail = registerAlertEmail(app, prisma);
const playerReports = new IptvPlaybackDiagnostics();
const monitor = registerMonitor(app, prisma, async now => { const [snapshot, waits, boundaries] = await Promise.all([collect(prisma, iptvHealth, [
  { name: "casting-proxy", url: castingProxyUrl, path: "/health" },
  { name: "network-config-service", socket: networkConfigSocketPath, path: "/gateway" },
  { name: "guest-check", socket: networkConfigSocketPath, path: "/guest-check" },
  { name: "device-manager", socket: deviceManagerSocketPath, url: deviceManagerUrl, path: "/health" },
  { name: "portal-service", socket: portalServiceSocketPath, url: portalServiceUrl, path: "/ready" },
  { name: "pms-service", socket: pmsServiceSocketPath, url: pmsServiceUrl, path: "/status" },
  { name: "security-service", socket: securityService.socketPath, url: securityService.url, path: "/status" },
  { name: "device-status", socket: deviceStatus.socketPath, url: deviceStatus.url, path: "/status" },
  { name: "iptv-probe", socket: process.env.IPTV_PROBE_SOCKET_PATH ?? "/run/iptv-probe/probe.sock", url: process.env.IPTV_PROBE_URL, path: "/results" },
  { name: "headend-service", socket: headendService.socketPath, url: headendService.url, path: "/status" },
  { name: "iptv-hls", socket: process.env.IPTV_HLS_SOCKET_PATH ?? "/run/iptv-hls/hls.sock", url: process.env.IPTV_HLS_URL, path: "/status" },
], now), review.check(), isolation.check(hlsRoutes.tickets, now)]); return { ...snapshot, conditions: [...snapshot.conditions, ...waits.conditions, ...boundaries.conditions], skipped: [...snapshot.skipped, ...waits.skipped, ...boundaries.skipped] }; }, async (services) => { await availability.record(services); await alertEmail.run(); await reports.run(); }, journeys, async (snapshot,now) => ({
  pages:diagnosePages(snapshot,pageMeter,journeys,sessionMeter),
  channels:await diagnoseChannels(snapshot,prisma,iptvHealth,playerReports,now),
  journeys:experience.report(snapshot,roomDevices.coverage(Date.now())),
}));
registerGuestCare(app, prisma, experience, monitor.readings, roomDevices.observations);
const castPages = registerCastPage(app, prisma, { call: callDevices, rotate: rotateCodeByRoomNumber, gate: meetingRooms.gate, media: castMedia(prisma, { dir: MEDIA_DIR, make: (...a) => hlsClient.picture(...a) }) });
const hlsRoutes = registerIptvHls(app, prisma, iptvHealth, hlsClient);
hlsRoutes.catchUp.start(app);
registerIptvRoutes(app, prisma, iptvHealth, { status: () => hlsClient.status(), viewers: hlsRoutes.viewers });
registerIptvExport(app, prisma);
registerFilms(app, prisma, { dir: MEDIA_DIR, money, pin: registerChannelPackages(app, prisma) }).start();
registerHeadend(app, prisma, headendService, () => void iptvHealth.refreshTargets().catch(() => {})).start();
const hostDevice = hostService(app, deviceStatus, "");
registerLogExport(app, prisma, async (path) => {
  const { status, body } = await hostSecurity.call(path);
  if (status !== 200) throw new Error("security-service answered " + status);
  return body;
}).start();
registerBrief(app, prisma, false, requirePermission("system.view"));
const trends = registerTrends(app, prisma, [...hotelReadings({
  db: prisma, health: iptvHealth, sessions: async () => (await app.wifi.activeSessions()).length,
  devices: () => callDevices("GET", "devices"), security: (path) => hostSecurity.call(path), lines: () => gatewayRequest(networkConfigSocketPath, undefined, "/lines"),
}), async () => ({ rating: await rating.score() }), async () => {
  const to = Math.floor(Date.now() / STEP) * STEP, [mended, roomsReset] = await Promise.all([review.mended(to - STEP, to), roomReady.reset(to - STEP, to)]);
  return { ...mended, roomsReset };
}]);
async function restartDevice(id: string) {
  const at = "devices/" + encodeURIComponent(id), [device, actions] = await Promise.all([askDevices<{ mac?: string | null; state: { nowPlaying?: unknown } }>(at), askDevices<{ key: string; id: string }[]>(at + "/actions")]), reboot = actions.find((a) => a.id === "reboot");
  if (!reboot) throw new Error("This device can’t be restarted from here.");
  if (device.state.nowPlaying) throw new Error("Not restarted, because a guest is casting.");
  const { status, body } = await callDevices("POST", `${at}/actions/${reboot.key}`, {}, "automation"), text = (body as { message?: string } | null)?.message;
  if (status !== 200) {
    // A device that hangs takes no orders. If its switch powers it, and staff allowed that, the socket can restart it.
    const socket = device.mac ? await callDevices("POST", "equipment/restart", { mac: device.mac, careful: true }, "automation") : null;
    if (socket?.status === 200) return (socket.body as { message: string }).message;
    throw new Error(text ?? "The device did not restart.");
  }
  return text ?? "Restarting.";
}
/** The answer of a host service. Anything but success counts as not known. */
async function answered(work: Promise<{ status: number; body: unknown }>) {
  const { status, body } = await work;
  if (status !== 200) throw new Error("answered " + status);
  return body;
}
const askGateway = (path?: string) => answered(gatewayRequest(networkConfigSocketPath, undefined, path)), askSecurity = (path: string) => answered(hostSecurity.call(path)), askDevices = <T,>(path: string) => answered(callDevices("GET", path)) as Promise<T>;
const backupState = async () => {
  const path = process.env.CASTING_BACKUP_STATUS_PATH ?? "/run/casting-backup-status/status.json", now = Date.now(), s = await readStatus(path, now);
  if (!s.available) return null;
  const checked = (await readHistory(path).catch(() => [])).some((b) => b.verification?.status === "succeeded" && now - Date.parse(b.verification.finishedAt ?? b.verification.requestedAt) < 30 * 86_400_000);
  return { lastSuccessAt: s.configured ? s.lastSuccessAt : null, failing: s.lastAttempt?.outcome === "failed" || s.alerts.length > 0, verified: checked };
};
const firstPassword = async () => !!(await stillFirst(app.users));
const rating = registerRating(app, prisma, {
  gateway: askGateway, security: () => askSecurity("/status"), devices: () => askDevices("devices"), weakKey: () => weakKey, firstPassword, firewall: async () => (await securitySample(prisma, Date.now())).firewall,
  backup: backupState,
});
const hotelEvents = registerEvents(app, prisma, { security: askSecurity, gateway: askGateway, lines: () => askGateway("/lines") as Promise<{ lines: { id: string; day: (number | null)[][] }[] }>, devices: () => askDevices("devices"), deviceEvents: () => askDevices("events?limit=2000"), equipment: () => askDevices("equipment/events"), air: () => askDevices("air/events") });
const hotelCauses = registerInvestigate(app, prisma, {
  devices: () => askDevices("devices"), equipment: () => askDevices("equipment"), places: () => askDevices("places"), where: (macs) => askDevices("equipment/where?mac=" + macs.join(",")), events: hotelEvents.read,
  gateway: () => askGateway() as ReturnType<Sources["gateway"]>, lines: () => askGateway("/lines") as ReturnType<Sources["lines"]>,
});
const equipmentDays = async (): Promise<EquipmentDays> => {
  const [{ items }, days] = await Promise.all([askDevices<{ items: { id: string; name: string }[] }>("equipment"), askDevices<EquipmentDays["days"]>("equipment/days?days=400")]);
  return { items, days };
};
const availability = registerAvailability(app, prisma, equipmentDays);
const reports = registerReports(app, prisma, { equipment: equipmentDays, mail: alertEmail.mail, lines: async () => {
  const [{ config }, { lines }] = await Promise.all([askGateway(), askGateway("/lines")]) as [{ config: { ports: { portId: string; name?: string }[] } }, { lines: { id: string; tests: { down: number | null; up: number | null }[] }[] }];
  return lines.flatMap((l) => { const t = l.tests.filter((v) => v.down !== null && v.up !== null).at(-1); return t ? [{ name: config.ports.find((p) => p.portId === l.id)?.name || "Internet (port " + l.id.replace("port", "") + ")", down: t.down!, up: t.up! }] : []; });
} });
const trafficHistory = registerTrafficHistory(app, prisma, askSecurity, () => askGateway("/tables"));
const tellTv = (action: string) => async (id: string) => {
  const { status, body } = await callDevices("POST", `devices/${encodeURIComponent(id)}/actions/${action}`, {}, "automation");
  return status === 200 ? null : (body as { message?: string } | null)?.message ?? "The TV did not answer.";
};
const tvsToSleep = async (room: string) => { const devices = await askDevices<RoomDevice[]>("devices"); return tvsOff(room, devices, tellTv("standby"), standby.ask(room)); };
const ringAlarms = alarmTvs(prisma, async (room) => tvsOn(room, await askDevices<RoomDevice[]>("devices"), tellTv("wake")), (m) => app.log.warn(m));
setInterval(() => { ringAlarms().catch((err) => app.log.error(err, "Could not look for alarms that ring soon")); }, 10_000).unref();
type Box = { id: string; name: string; platform: string; castBuiltIn?: boolean; roomNumber?: string; state: { status: string; lastSeen?: string; nowPlaying?: unknown; power?: string | null } };
const clearRecords = registerRecordKeeping(app, prisma);
setInterval(() => { clearRecords().catch((err) => app.log.error(err, "Could not clear old records")); }, 3_600_000).unref();
const roomReady = registerRoomReady(app, prisma, {
  async facts() {
    const now = new Date();
    const [rooms, plans, codes, boxes, quality, places] = await Promise.all([
      prisma.room.findMany({ where: { isActive: true }, orderBy: { roomNumber: "asc" }, include: { tablet: { select: { lastSeen: true, tokenHash: true } }, requests: { where: { doneAt: null }, select: { title: true } },
        orders: { where: { state: { in: ["NEW", "PREPARING", "ON_THE_WAY"] } }, select: { id: true } }, castSessions: { where: { status: "ACTIVE", expiresAt: { gt: now } }, select: { id: true } } } }),
      prisma.wifiPlan.findMany({ select: { id: true, durationMinutes: true } }),
      prisma.wifiCode.findMany({ where: { kind: "GUEST", roomNumber: { not: null }, revokedAt: null, firstUsedAt: { gt: new Date(+now - 400 * 86_400_000) } }, select: { roomNumber: true, planId: true, firstUsedAt: true } }),
      askDevices<Box[]>("devices"), askDevices<{ devices: { id: string; test: { at: number; ok: boolean } | null }[] }>("casting/quality"), askDevices<{ wrong: { device: string }[] }>("places").catch(() => ({ wrong: [] })),
    ]);
    const lasts = new Map(plans.map((p) => [p.id, p.durationMinutes * 60_000])), live = new Map<string, number>(), tests = new Map(quality.devices.map((d) => [d.id, d.test])), wrong = new Set(places.wrong.map((w) => w.device));
    for (const c of codes) if (+c.firstUsedAt! + (lasts.get(c.planId) ?? 0) > +now) live.set(c.roomNumber!, (live.get(c.roomNumber!) ?? 0) + 1);
    return rooms.map((r) => {
      const mine = boxes.filter((b) => b.roomNumber === r.roomNumber);
      return { room: r.roomNumber, occupied: occupied(r), left: null, casting: r.castSessions.length, codes: live.get(r.roomNumber) ?? 0, tablet: r.tablet?.tokenHash ? +(r.tablet.lastSeen ?? 0) : null,
        requests: r.requests.map((q) => q.title), orders: r.orders.length, wrong: mine.filter((b) => wrong.has(b.id)).map((b) => b.name),
        devices: mine.map((b) => ({ id: b.id, name: b.name, kind: b.platform === "chromecast" || b.castBuiltIn ? "cast" as const : "tv" as const, status: b.state.status, seen: b.state.lastSeen ? Date.parse(b.state.lastSeen) : null, playing: !!b.state.nowPlaying, standby: b.platform === "android-tv" && b.state.power !== "on", test: tests.get(b.id) ?? null })) };
    });
  },
  clear: async (room) => { await endRoomStay(app, room); await rotateCodeByRoomNumber(room, true); },
  test: async (id) => { await answered(callDevices("POST", `casting/test/${encodeURIComponent(id)}`, {}, "schedule")); },
  off: tvsToSleep,
  ask: async (roomNumber, title) => { const room = await prisma.room.findUnique({ where: { roomNumber } }); if (room) await prisma.roomRequest.create({ data: { roomId: room.id, title, source: "automation" } }); },
});
registerOpening(app, prisma, { services: monitor.readings, gateway: askGateway, rooms: roomReady.facts, health: iptvHealth, weakKey: () => weakKey, firstPassword, backup: backupState });
const automation = registerAutomation(app, prisma, hotelEvents, {
  isolate: async (mac, minutes, name) => { await answered(hostSecurity.call("/isolate", "POST", { mac, minutes, automation: name })); },
  restart: (id) => restartDevice(id),
  power: async (id) => {
    const { status, body } = await callDevices("POST", `equipment/${encodeURIComponent(id)}/restart`, { careful: true }, "automation"), text = (body as { message?: string } | null)?.message;
    if (status !== 200) throw new Error(text ?? "It did not restart.");
    return text ?? "Restarting.";
  },
  off: tvsToSleep,
  email: alertEmail.notify,
});
let worked: Uptime | undefined;
startReporter(
  app, prisma,
  { socketPath: deviceManagerSocketPath, url: deviceManagerUrl },
  roomDevices.observations,
  () => iptvHealth.refreshTargets(),
  monitor.signals,
  { allowed: monitor.repairsAllowed, run: async service => {
    switch (service) {
      case "feeds": case "iptv-probe": return iptvHealth.restoreTargets();
      case "iptv-hls": return hlsRoutes.recover();
      case "portal-service": return app.reconciler.runChecked();
    }
  } },
  monitor.quality,
  () => gatewaySample(async (service) => {
    const { status, body } = await (service === "device" ? hostDevice.call("/status") : service === "security" ? hostSecurity.call("/status") : gatewayRequest(networkConfigSocketPath));
    if (status !== 200) throw Error("Not available");
    return body;
  }),
  async (rules) => {
    const result = await hostSecurity.call("/standard", "PUT", rules);
    const receipt = result.body as { firewallVersion?: number; applied?: boolean };
    return result.status === 200 && (receipt?.firewallVersion === 1 ? receipt.applied === true : rules.firewall === undefined);
  },
  () => { const now = trends.latest(); return now && { at: now.at, values: now.reading }; },
  async () => {
    // Thirty days barely move within a few minutes.
    if (!worked || Date.now() - worked.at > 300_000) {
      const now = new Date(), gear = await askDevices<{ items: { status: string }[] }>("equipment").catch(() => null);
      worked = uptimeSample((await readAvailability(prisma, equipmentDays, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29), new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), +now)).items, gear && gear.items, +now);
    }
    return worked;
  },
  hotelCauses,
  async (offer) => {
    const { status, body } = await hostDevice.call("/update", offer ? "POST" : "GET", offer);
    if (status !== 200) throw Error("Not available");
    return body;
  },
  staffDevices,
);
const channelViewing = new ChannelViewing(prisma);
registerIptvPlayback(app, prisma, iptvHealth, playerReports, channelViewing);
registerChannelViewing(app, prisma, channelViewing);
registerIptvSettings(app, prisma, iptvHealth);
registerIptvGuide(app, prisma, Date.now, manualGuide);
const guideSync = registerGuideSync(app, prisma);
setInterval(() => {
  app.uploads.sweep().catch((err) => app.log.error(err, "Could not sweep unfinished media uploads"));
}, 3600_000).unref();

// Landing Page APIs
const landingPageUpdateSchema = z.object({
  // Only editable text and presentation belong here. The page owns step order and identity.
  instructionEdits: z.array(instructionSchema.pick({ title: true, description: true, iconType: true })
    .extend({ id: z.string().min(1) })).refine(rows =>
      new Set(rows.map(row => row.id)).size === rows.length, "Duplicate casting instruction").optional(),
  castProgram:castProgram.optional(),
  hotelName: z.string().optional(),
  subtitle: z.string().optional(),
  welcomeTitle: z.string().optional(),
  welcomeMessage: z.string().optional().nullable(),
  guestName: z.string().optional().nullable(),
  logoUrl: z.string().optional().nullable(),
  backgroundImageUrl: z.string().optional().nullable(),
  heroImageUrl: z.string().optional().nullable(),
  primaryColor: z.string().optional(),
  secondaryColor: z.string().optional(),
  tertiaryColor: z.string().optional(),
  quaternaryColor: z.string().optional(),
  showTemperature: z.boolean().optional(),
  showDateTime: z.boolean().optional(),
  footerCredit: z.string().optional().nullable(),
  pairingSiteHost: z.string().optional().nullable(),
  websiteUrl: website.optional(),
  remoteHint: z.string().optional().nullable(),
  weatherLabel: z.string().optional().nullable(),
  weatherDisplay: z.string().optional().nullable(),
  tvBackgroundImageUrl: z.string().optional().nullable(),
  tvNavItems: z.array(z.any()).optional().nullable(),
});

app.get("/api/landing-page", async () => {
  let landingPage = await prisma.hotelLandingPage.findFirst({
    include: { instructions: { orderBy: { sortOrder: "asc" } } },
  });

  if (!landingPage) {
    const defaultNav = [
      { label: "Radio", icon: "radio" },
      { label: "TV", icon: "tv" },
      { label: "Cast", icon: "cast", highlight: true },
      { label: "Connect", icon: "link" },
      { label: "Concierge", icon: "concierge" },
    ];
    landingPage = await prisma.hotelLandingPage.create({
      data: {
        hotelName: "Grand Hotel",
        subtitle: "Your Stay Awaits",
        welcomeTitle: "Welcome to Grand Hotel",
        footerCredit: "Powered by Hotel Cast",
        remoteHint:
          "To return to television press button MENU or BACK on your TV remote control.",
        tvNavItems: defaultNav,
        primaryColor: "#8A6A2F",
        secondaryColor: "#23262B",
        tertiaryColor: "#CCCC00",
        quaternaryColor: "#00CC00",
        instructions: {
          create: [
            {
              stepNumber: 1,
              title: "Wi-Fi",
              description:
                "Connect your device to the hotel's Wi-Fi network: **HotelGuest**",
              sortOrder: 0,
            },
            {
              stepNumber: 2,
              title: "Pair your device",
              description:
                "Open your device at the pairing link below and enter your room code, or scan the QR code.",
              sortOrder: 1,
              iconType: "qr",
            },
            {
              stepNumber: 3,
              title: "Cast",
              description:
                "Share the content of your favourite apps with the **CAST** button",
              sortOrder: 2,
              iconType: "cast",
            },
          ],
        },
      },
      include: { instructions: { orderBy: { sortOrder: "asc" } } },
    });
  }

  return {...landingPage,castProgram:await readCastProgram(prisma)};
});

app.put(
  "/api/landing-page",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const parsed = landingPageUpdateSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    const { castProgram: program, instructionEdits = [], ...fields } = parsed.data;
    return prisma.$transaction(async tx => {
      const page = await tx.hotelLandingPage.findFirst({ select: { id: true } }) ??
        await tx.hotelLandingPage.create({
          data: { hotelName: "Welcome to Hotel", subtitle: "Your Stay Awaits", welcomeTitle: "Welcome" },
          select: { id: true },
        });
      const pageId = page.id;
      if(program){
        const local=program.slides.filter(s=>s.url.startsWith("/media/files/"));
        if(local.length){
          const files=await tx.mediaGallery.findMany({where:{uploaded:true,isActive:true,url:{in:local.map(s=>s.url)}},select:{url:true,type:true}});
          if(local.some(s=>!files.some(f=>f.url===s.url && f.type===s.type)))
            throw app.httpErrors.badRequest("Select active uploads with the correct media type.");
        }
        await tx.siteConfig.upsert({where:{id:castProgramKey},create:{id:castProgramKey,payload:program},update:{payload:program}});
      }
      // A step may have been removed since the editor loaded. Abort the entire
      // transaction, including the slide programme and any earlier step edits.
      for (const { id, ...data } of instructionEdits) {
        const result = await tx.landingPageInstruction.updateMany({ where: { id, landingPageId: pageId }, data });
        if (result.count !== 1) throw app.httpErrors.conflict("Casting instructions changed. Reload and review them before saving.");
      }
      const updated = await tx.hotelLandingPage.update({
        where: { id: pageId },
        data: { ...fields, tvNavItems: jsonOrNull(fields.tvNavItems) },
        include: { instructions: { orderBy: { sortOrder: "asc" } } },
      });
      return {...updated,castProgram:program ?? await readCastProgram(tx)};
    });
  },
);

app.post(
  "/api/landing-page/instructions",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const parsed = instructionSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    let landingPage = await prisma.hotelLandingPage.findFirst();
    if (!landingPage) {
      return reply.badRequest("Landing page not found");
    }

    const instruction = await prisma.landingPageInstruction.create({
      data: {
        ...parsed.data,
        landingPageId: landingPage.id,
        sortOrder: parsed.data.sortOrder ?? parsed.data.stepNumber,
      },
    });

    return reply.code(201).send(instruction);
  },
);

app.put(
  "/api/landing-page/instructions/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const parsed = instructionSchema.partial().safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    const instruction = await prisma.landingPageInstruction.update({
      where: { id },
      data: parsed.data,
    });

    return instruction;
  },
);

app.delete(
  "/api/landing-page/instructions/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;

    await prisma.landingPageInstruction.delete({ where: { id } });

    return { message: "Instruction deleted" };
  },
);

// Hotel Menus APIs
const menuSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().optional(),
  category: z.string().optional(),
  sortOrder: z.number().optional(),
  isActive: z.boolean().optional(),
  ordering: z.boolean().optional(),
  opensAt: z.number().int().min(0).max(1439).nullable().optional(),
  closesAt: z.number().int().min(0).max(1439).nullable().optional(),
  readyMinutes: z.number().int().min(5).max(240).optional(),
  minibar: z.boolean().optional(),
});

const menuItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().optional(),
  price: z.string().optional(),
  priceCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
  tillCode: z.string().trim().max(40).transform((v) => v || null).nullable().optional(),
  imageUrl: z.string().optional(),
  sortOrder: z.number().optional(),
  isAvailable: z.boolean().optional(),
});

// Public: guests and TVs see only menus that are on, with dishes that are available.
app.get("/api/menus", async () => {
  return prisma.hotelMenu.findMany({
    where: { isActive: true },
    include: { items: { where: { isAvailable: true }, orderBy: { sortOrder: "asc" } } },
    orderBy: { sortOrder: "asc" },
  });
});

app.get("/api/menus/currency", { preHandler: requirePermission("content.manage") }, async () => ({ currency: await currency() }));

// The console also needs what is switched off.
app.get("/api/admin/menus", { preHandler: requirePermission("content.manage") }, async () => {
  return prisma.hotelMenu.findMany({
    include: { items: { orderBy: { sortOrder: "asc" } } },
    orderBy: { sortOrder: "asc" },
  });
});

app.post("/api/menus", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const parsed = menuSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  const menu = await prisma.hotelMenu.create({ data: parsed.data });
  return menu;
});

app.put("/api/menus/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  // Partial, so the console can switch a menu on or off without resending it.
  const parsed = menuSchema.partial().safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  return changeContent(req, reply, match => prisma.hotelMenu.update({
      where: { id, ...match },
      data: parsed.data,
    }));
});

app.delete(
  "/api/menus/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    return changeContent(req, reply, async match => {
      await prisma.hotelMenu.delete({ where: { id, ...match } });
      return { message: "Menu deleted" };
    });
  },
);

app.post(
  "/api/menus/:menuId/items",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const menuId = (req.params as { menuId: string }).menuId;
    const parsed = menuItemSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    return changeContent(req, reply, () => prisma.menuItemEntry.create({
      data: { ...parsed.data, menuId },
    }));
  },
);

app.put(
  "/api/menus/items/:itemId",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const itemId = (req.params as { itemId: string }).itemId;
    const parsed = menuItemSchema.partial().safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    return changeContent(req, reply, match => prisma.menuItemEntry.update({
        where: { id: itemId, ...match },
        data: parsed.data,
      }));
  },
);

app.delete(
  "/api/menus/items/:itemId",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const itemId = (req.params as { itemId: string }).itemId;
    return changeContent(req, reply, async match => {
      await prisma.menuItemEntry.delete({ where: { id: itemId, ...match } });
      return { message: "Menu item deleted" };
    });
  },
);

registerCampaigns(app, prisma);

// Services APIs
// A cleared field arrives as null. Category has no empty value, so null means General.
const serviceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).nullish(),
  category: z.string().max(60).nullish().transform((v) => (v === null ? "General" : v)),
  phoneNumber: z.string().max(40).nullish(),
  email: z.string().email().nullish(),
  hours: z.string().max(120).nullish(),
  iconUrl: z.string().url().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().optional(),
});

app.get("/api/admin/services", { preHandler: requirePermission("content.manage") }, async (_req, reply) => {
  reply.header("Cache-Control", "private, no-store");
  return prisma.hotelService.findMany({ orderBy: { sortOrder: "asc" } });
});

app.get("/api/services", async () => {
  const services = await prisma.hotelService.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: "asc" },
  });
  return services;
});

app.post("/api/services", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const parsed = serviceSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  const service = await prisma.hotelService.create({ data: parsed.data });
  return service;
});

app.put(
  "/api/services/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const parsed = serviceSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    return changeContent(req, reply, match => prisma.hotelService.update({
        where: { id, ...match },
        data: parsed.data,
      }));
  },
);

app.delete(
  "/api/services/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    return changeContent(req, reply, async match => {
      await prisma.hotelService.delete({ where: { id, ...match } });
      return { message: "Service deleted" };
    });
  },
);

// Custom Pages APIs
const pageSchema = z.object({
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(160).regex(/^[a-z0-9-]+$/),
  content: z.string(),
  backgroundColor: z.string().optional(),
  textColor: z.string().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().optional(),
});

// Public: guests and TVs see only published pages.
app.get("/api/pages", async () => {
  return prisma.customPage.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" } });
});

// The console also needs drafts.
app.get("/api/admin/pages", { preHandler: requirePermission("content.manage") }, async () => {
  return prisma.customPage.findMany({ orderBy: { sortOrder: "asc" } });
});

app.post("/api/pages", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const parsed = pageSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  return changeContent(req, reply, () => prisma.customPage.create({ data: parsed.data }));
});

app.put("/api/pages/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const parsed = pageSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  return changeContent(req, reply, match => prisma.customPage.update({
      where: { id, ...match },
      data: parsed.data,
    }));
});

app.delete(
  "/api/pages/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    return changeContent(req, reply, async match => {
      await prisma.customPage.delete({ where: { id, ...match } });
      return { message: "Page deleted" };
    });
  },
);

// Schedules APIs
const time = z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Enter a date and time.");
const scheduleSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(2000).nullish(),
  type: z.string().optional(),
  startTime: time,
  endTime: time.nullish(),
  date: time.optional(),
  location: z.string().max(120).nullish(),
  isActive: z.boolean().optional(),
}).refine(row => !row.endTime || Date.parse(row.endTime) > Date.parse(row.startTime),
  "The event must end after it starts.");

app.get("/api/admin/schedules", { preHandler: requirePermission("content.manage") }, async (_req, reply) => {
  reply.header("Cache-Control", "private, no-store");
  return prisma.schedule.findMany({ orderBy: { startTime: "asc" } });
});

app.get("/api/schedules", async () => {
  const schedules = await prisma.schedule.findMany({
    where: { isActive: true },
    orderBy: { startTime: "asc" },
  });
  return schedules;
});

app.post("/api/schedules", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const parsed = scheduleSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  const schedule = await prisma.schedule.create({
    data: {
      ...parsed.data,
      startTime: new Date(parsed.data.startTime),
      endTime: parsed.data.endTime && new Date(parsed.data.endTime),
      date: parsed.data.date ? new Date(parsed.data.date) : undefined,
    },
  });
  return schedule;
});

app.put(
  "/api/schedules/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const parsed = scheduleSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    return changeContent(req, reply, match => prisma.schedule.update({
        where: { id, ...match },
        data: {
          ...parsed.data,
          startTime: new Date(parsed.data.startTime),
          endTime: parsed.data.endTime && new Date(parsed.data.endTime),
          date: parsed.data.date ? new Date(parsed.data.date) : undefined,
        },
      }));
  },
);

app.delete(
  "/api/schedules/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    return changeContent(req, reply, async match => {
      await prisma.schedule.delete({ where: { id, ...match } });
      return { message: "Schedule deleted" };
    });
  },
);

// Media Gallery APIs
const mediaSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().optional(),
  url: z.url({ protocol: /^https?$/ }),
  type: z.enum(["IMAGE","VIDEO","AUDIO","DOCUMENT"]).optional(),
  isActive: z.boolean().optional(),
  category: z.string().trim().min(1).max(100).optional(),
  sortOrder: z.number().optional(),
});

// Every column but the BIGINT bytes, which JSON can't carry.
const linkSelect = { id: true, title: true, description: true, url: true, type: true, category: true, isActive: true, sortOrder: true, uploaded: true, fileName: true, mime: true, posterId: true, createdAt: true, updatedAt: true } as const;

app.get("/api/admin/media", { preHandler: requirePermission("content.manage") }, async (_req, reply) => {
  reply.header("Cache-Control", "private, no-store");
  return prisma.mediaGallery.findMany({ where: { uploaded: false }, select: linkSelect, orderBy: { sortOrder: "asc" } });
});

app.get("/api/media", async () => {
  // Link rows only: uploads belong to /api/library, and their BIGINT bytes can't be sent as JSON.
  const media = await prisma.mediaGallery.findMany({
    where: { isActive: true, uploaded: false },
    orderBy: { sortOrder: "asc" },
    select: linkSelect,
  });
  return media;
});

app.post("/api/media", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const parsed = mediaSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  const media = await prisma.mediaGallery.create({ data: parsed.data, select: linkSelect });
  return media;
});

app.put("/api/media/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const parsed = mediaSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  // Link rows only: uploaded files are managed through /api/library.
  return changeContent(req, reply, match => prisma.mediaGallery.update({
    where: { id, uploaded: false, ...match }, data: parsed.data, select: linkSelect,
  }));
});

app.delete(
  "/api/media/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    return changeContent(req, reply, async match => {
      await prisma.mediaGallery.delete({ where: { id, uploaded: false, ...match } });
      return { message: "Media deleted" };
    });
  },
);

startCastFollow(prisma, { socketPath: deviceManagerSocketPath, url: deviceManagerUrl }, (roomNumber) =>
  app.users.addAudit({ username: "automatic", method: "PATCH", route: "Casting address follows device", target: roomNumber, status: 200 }));

setInterval(() => {
  const now = new Date();
  prisma.castSession.updateMany({
    where: { status: "ACTIVE", expiresAt: { lt: now } },
    data: { status: "EXPIRED", endedAt: now },
  }).catch(() => app.log.error("Could not end the casts that ran out. The next round tries again."));
}, cleanupIntervalSeconds * 1000);
// A database that stalls, as after a power cut, fails a round of some background job. That must not stop the hotel's API.
// The text of the error can hold guest details, so only its kind is logged.
process.on("unhandledRejection", (error) => {
  const { name, code } = (error ?? {}) as { name?: string; code?: string };
  app.log.error({ name, code }, "A background job failed. The next round tries again.");
});

ensureBootstrapAdmin(app.users, adminUsername, adminPassword, commissioningHash, appliance || !!process.env.FLEET_RECOVERY_PUBLIC_KEY)
  .then((created) => {
    if (created) app.log.info(`Created the first Administrator account "${adminUsername}"`);
  })
  .then(() => useHotelTime(prisma).catch((err) => app.log.error(err, "Could not read the hotel's time zone")))
  .then(() => adoptDesigns(app.wifi).catch((err) => app.log.error(err, "Could not move the older sign-in pages into areas")))
  .then(() => app.listen({ port, host: "0.0.0.0" }))
  .then(() => {
    portalSettings(app).then((s) => seedIfEmpty(app.tv, app.log, s.networkName)).catch((err) => app.log.error(err, "Could not seed TV classes"));
    app.localInfo.start(app.log);
    // Push the allowlist straight away: portal-service blocks everyone until it gets one.
    void app.reconciler.runOnce();
    app.reconciler.start();
    if (process.env.NODE_ENV !== "test") {
      guideSync.start();
      iptvHealth.start();
      monitor.start();
      void app.pmsSync.runOnce();
      app.pmsSync.start();
      app.charges = new ChargePoster(app.wifi, app.pmsClient, { warn: (m) => app.log.warn(m) });
      app.charges.start();
      deviceTasks.start();
      hotelEvents.start();
      automation.start();
      trafficHistory.start();
      meetingRooms.start();
      castCare.start();
      castPages.start();
      rating.start();
      routerCare.start();
      pathCare.start();
      socketHours.start();
      capacity.start();
  autoShare.start();
  changeWatch.start();
      roomReady.start();
      channelCare.start();
    }
  })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
