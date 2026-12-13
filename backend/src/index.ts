import { startReporter } from "./fleet/reporter.js";
import { registerTablets } from "./tablets.js";
import { registerTvPairing } from "./guest-services/pairing.js";
import { registerTvRoom } from "./guest-services/room-state.js";
import { registerGuestStaffRoutes } from "./guest-services/staff-routes.js";
import Fastify from "fastify";
import cors from "@fastify/cors";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { nanoid } from "nanoid";
import os from "node:os";
import { prisma } from "./db.js";
import { jsonOrNull } from "./prisma-json.js";
import { requirePermission } from "./auth.js";
import { registerBackupStatus } from "./backup-status.js";
import { registerAudit } from "./audit.js";
import { registerUserRoutes } from "./user-routes.js";
import { ensureBootstrapAdmin, PrismaUserStore } from "./users.js";
import { registerNetworkRoutes } from "./network-routes.js";
import { registerDeviceRoutes } from "./device-routes.js";
import { HttpPortalClient } from "./portal-client.js";
import { endRoomStay, portalSettings, registerPortalRoutes } from "./portal-routes.js";
import { registerWifiRoutes } from "./wifi-routes.js";
import { WifiReconciler } from "./wifi-reconcile.js";
import { PrismaWifiStore } from "./wifi-store.js";
import { PrismaTvStore } from "./tv/store.js";
import { registerTvRoutes, seedIfEmpty } from "./tv/routes.js";
import { registerLocalInfoRoutes } from "./local-info/routes.js";
import { LocalInfo, PrismaLocalInfoStore } from "./local-info/service.js";
import { loadAirports } from "./local-info/airports.js";
import { zodMessage } from "./zod-message.js";
import { AttemptLimiter } from "./attempt-limiter.js";
import { registerErrorHandler } from "./error-handler.js";
import { randomInt } from "node:crypto";
import { instructionSchema } from "./instruction-schema.js";
import { HttpPmsClient } from "./pms/client.js";
import { wirePms } from "./pms/routes.js";
import { personalizedWelcome, staffGuestFields } from "./pms/settings.js";
import { PrismaPmsStore } from "./pms/store.js";
import { fromGuestWifi } from "./guest-network.js";
import { z } from "zod";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PrismaMediaStore } from "./media/store.js";
import { Uploads } from "./media/uploads.js";
import { registerMediaRoutes } from "./media/routes.js";
import { dbTargets, ProbeHealth } from "./iptv/health.js";
import { HlsClient } from "./iptv/hls-client.js";
import { registerIptvRoutes } from "./iptv/routes.js";
import { registerIptvSettings } from "./iptv/settings.js";
import { registerIptvGuide } from "./iptv/guide.js";
import { registerIptvPlayback } from "./iptv/playback.js";
import { registerIptvHls } from "./iptv/hls-routes.js";

const app = Fastify({ logger: true });
const port = Number(process.env.BACKEND_PORT ?? 4000);
const pairingCodeTtlSeconds = Number(
  process.env.PAIRING_CODE_TTL_SECONDS ?? 300,
);
const sessionTtlMinutes = Number(process.env.SESSION_TTL_MINUTES ?? 720);
const jwtSecret = process.env.JWT_SECRET ?? "change-me-in-production";
// Only used to create the first Administrator when there are no accounts yet.
const adminUsername = process.env.ADMIN_USERNAME ?? "admin";
const adminPassword = process.env.ADMIN_PASSWORD ?? "admin123";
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

const roomCreateSchema = z.object({
  roomNumber: z.string().min(1),
  chromecastIp: z.string().ip(),
  brandTheme: z.string().optional(),
});

const pairSchema = z.object({
  pairingCode: z.string().length(4),
  guestDeviceId: z.string().min(4),
});

const proxyAuthorizeSchema = z.object({
  guestDeviceId: z.string().min(4),
});

function generatePairingCode(): string {
  return String(randomInt(1000, 10000));
}

async function rotateCodeByRoomNumber(roomNumber: string) {
  const code = generatePairingCode();
  const pairingCodeUntil = new Date(Date.now() + pairingCodeTtlSeconds * 1000);
  return prisma.room.update({
    where: { roomNumber },
    data: { pairingCode: code, pairingCodeUntil },
  });
}

app.register(cors, { origin: true });
app.register(sensible);
registerErrorHandler(app);
app.register(jwt, { secret: jwtSecret });
app.decorate("users", new PrismaUserStore(prisma));
app.decorate("wifi", new PrismaWifiStore(prisma));
app.decorate("tv", new PrismaTvStore(prisma));
app.decorate("portal", new HttpPortalClient({ socketPath: portalServiceSocketPath, url: portalServiceUrl }));
app.decorate("reconciler", new WifiReconciler(app.wifi, app.portal, app.log));
wirePms(app, {
  client: new HttpPmsClient({ socketPath: pmsServiceSocketPath, url: pmsServiceUrl }),
  store: new PrismaPmsStore(prisma),
  rotatePairing: async (room) => void (await rotateCodeByRoomNumber(room)),
});
registerAudit(app);
registerUserRoutes(app);

type GuestProxyJwtPayload = {
  sid: string;
  gdid: string;
  roomNumber: string;
  scope: "cast:proxy";
};

app.get("/", async () => ({
  name: "casting-platform-api",
  health: "/health",
  docs: "Use /api/* routes; POST /api/auth/login for admin token.",
}));

app.get("/health", async () => ({ ok: true }));

app.post("/api/rooms", { preHandler: requirePermission("guests.manage") }, async (req, reply) => {
  const parsed = roomCreateSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  const room = await prisma.room.create({
    data: {
      ...parsed.data,
      pairingCode: generatePairingCode(),
      pairingCodeUntil: new Date(Date.now() + pairingCodeTtlSeconds * 1000),
    },
  });
  return reply.code(201).send(room);
});

app.get("/api/rooms", { preHandler: requirePermission("guests.manage") }, async () =>
  prisma.room.findMany({ orderBy: { roomNumber: "asc" } }),
);

app.get("/api/rooms/:roomNumber/pairing-code", async (req, reply) => {
  const roomNumber = (req.params as { roomNumber: string }).roomNumber;
  const room = await prisma.room.findUnique({ where: { roomNumber } });
  if (!room) return reply.notFound("Room not found");

  if (!room.isActive) return reply.forbidden("Room is inactive");
  if (room.pairingCodeUntil.getTime() < Date.now()) {
    const rotated = await rotateCodeByRoomNumber(roomNumber);
    return {
      roomNumber,
      pairingCode: rotated.pairingCode,
      expiresAt: rotated.pairingCodeUntil,
    };
  }
  return {
    roomNumber,
    pairingCode: room.pairingCode,
    expiresAt: room.pairingCodeUntil,
  };
});

const roomGuestUpdateSchema = z.object({
  guestDisplayName: z.string().nullable(),
});

/** Public: in-room TV / apps — personalized welcome when guest is checked in on this room */
app.get("/api/rooms/:roomNumber/guest-experience", async (req, reply) => {
  const roomNumber = (req.params as { roomNumber: string }).roomNumber;
  const room = await prisma.room.findUnique({ where: { roomNumber } });
  if (!room || !room.isActive) return reply.notFound("Room not found");

  const landing = await prisma.hotelLandingPage.findFirst({
    select: { hotelName: true, guestName: true },
  });
  const hotelName = landing?.hotelName ?? "Hotel";
  // Guest Wi-Fi can reach this API (pairing); names go only to TV and staff networks.
  const guestName = fromGuestWifi(req.ip) ? undefined : room.guestDisplayName?.trim();

  return {
    roomNumber,
    guestDisplayName: guestName ?? null,
    checkedIn: Boolean(guestName),
    hotelName,
    personalizedWelcome: await personalizedWelcome(app.pmsStore, guestName, hotelName),
    cmsFallbackGuestName: landing?.guestName ?? null,
  };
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

// Codes are 4 digits, so wrong guesses are capped per device address.
const pairFailures = new AttemptLimiter(10, 10 * 60_000);

app.post("/api/pair", async (req, reply) => {
  const parsed = pairSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
  if (pairFailures.blocked(req.ip)) return reply.tooManyRequests("Too many tries. Wait a few minutes and scan the code on the TV again.");

  const room = await prisma.room.findFirst({
    where: {
      pairingCode: parsed.data.pairingCode,
      isActive: true,
      pairingCodeUntil: { gte: new Date() },
    },
  });

  if (!room) {
    pairFailures.fail(req.ip);
    return reply.unauthorized("Invalid or expired pairing code");
  }

  const session = await prisma.castSession.create({
    data: {
      guestDeviceId: parsed.data.guestDeviceId,
      guestSessionId: nanoid(16),
      roomId: room.id,
      expiresAt: new Date(Date.now() + sessionTtlMinutes * 60 * 1000),
    },
  });

  const proxyToken = app.jwt.sign(
    {
      sid: session.guestSessionId,
      gdid: parsed.data.guestDeviceId,
      roomNumber: room.roomNumber,
      scope: "cast:proxy",
    } satisfies GuestProxyJwtPayload,
    { expiresIn: `${sessionTtlMinutes}m` },
  );

  try {
    await fetch(`${castingProxyUrl}/api/proxy/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-proxy-secret": proxySharedSecret,
      },
      body: JSON.stringify({
        guestSessionId: session.guestSessionId,
        roomNumber: room.roomNumber,
        chromecastIp: room.chromecastIp,
      }),
    });
  } catch (error) {
    req.log.warn({ error }, "Failed to register session with casting proxy");
  }

  return reply.code(201).send({
    message: "Pairing successful",
    guestSessionId: session.guestSessionId,
    guestDeviceId: session.guestDeviceId,
    proxyToken,
    roomNumber: room.roomNumber,
    chromecastIp: room.chromecastIp,
    expiresAt: session.expiresAt,
  });
});

app.post(
  "/api/rooms/:roomNumber/end-session",
  { preHandler: requirePermission("guests.manage") },
  async (req, reply) => {
    const roomNumber = (req.params as { roomNumber: string }).roomNumber;
    const room = await prisma.room.findUnique({ where: { roomNumber } });
    if (!room) return reply.notFound("Room not found");

    await prisma.castSession.updateMany({
      where: { roomId: room.id, status: "ACTIVE" },
      data: { status: "TERMINATED", endedAt: new Date() },
    });
    const rotated = await rotateCodeByRoomNumber(roomNumber);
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
    managementNetwork: z
      .object({
        address: z.string().optional(),
        netmask: z.string().optional(),
        gateway: z.string().optional(),
        dnsPrimary: z.string().optional(),
        dnsSecondary: z.string().optional(),
      })
      .optional(),
    iptvNetwork: z
      .object({
        address: z.string().optional(),
        netmask: z.string().optional(),
        gateway: z.string().optional(),
        dhcpMin: z.string().optional(),
        dhcpMax: z.string().optional(),
        leaseSeconds: z.number().optional(),
        dhcpEnabled: z.boolean().optional(),
      })
      .optional(),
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
registerDeviceRoutes(app, { socketPath: deviceManagerSocketPath, url: deviceManagerUrl });
registerPortalRoutes(app, prisma);
registerWifiRoutes(app);
registerTvRoutes(app, prisma);
app.decorate("localInfo", new LocalInfo(new PrismaLocalInfoStore(prisma), fetch, loadAirports()));
registerLocalInfoRoutes(app);
const roomDevices = registerTablets(app, prisma);
registerTvPairing(app, prisma);
registerTvRoom(app, prisma);
registerGuestStaffRoutes(app, prisma);

const MEDIA_DIR = process.env.MEDIA_DIR ?? "/data/media";
mkdirSync(join(MEDIA_DIR, ".uploads"), { recursive: true });
app.decorate("media", new PrismaMediaStore(prisma));
app.decorate("uploads", new Uploads(MEDIA_DIR));
registerMediaRoutes(app, { dir: MEDIA_DIR });
const iptvHealth = new ProbeHealth({
  socketPath: process.env.IPTV_PROBE_SOCKET_PATH ?? "/run/iptv-probe/probe.sock",
  url: process.env.IPTV_PROBE_URL || undefined,
  loadTargets: dbTargets(prisma),
});
const hlsClient = new HlsClient({
  socketPath: process.env.IPTV_HLS_SOCKET_PATH ?? "/run/iptv-hls/hls.sock",
  url: process.env.IPTV_HLS_URL || undefined,
});
const hlsRoutes = registerIptvHls(app, prisma, iptvHealth, hlsClient);
registerIptvRoutes(app, prisma, iptvHealth, { status: () => hlsClient.status(), viewers: hlsRoutes.viewers });
startReporter(
  app, prisma,
  { socketPath: deviceManagerSocketPath, url: deviceManagerUrl },
  roomDevices.observations,
  () => iptvHealth.refreshTargets(),
);
registerIptvPlayback(app, prisma, iptvHealth);
registerIptvSettings(app, prisma, iptvHealth);
registerIptvGuide(app, prisma);
setInterval(() => {
  app.uploads.sweep().catch((err) => app.log.error(err, "Could not sweep unfinished media uploads"));
}, 3600_000).unref();

app.get("/api/sessions/:guestSessionId", async (req, reply) => {
  const guestSessionId = (req.params as { guestSessionId: string })
    .guestSessionId;
  const session = await prisma.castSession.findUnique({
    where: { guestSessionId },
    include: { room: true },
  });
  if (!session) return reply.notFound("Session not found");

  if (session.status !== "ACTIVE" || session.expiresAt.getTime() < Date.now()) {
    return reply.unauthorized("Session expired or terminated");
  }

  return {
    guestSessionId,
    guestDeviceId: session.guestDeviceId,
    chromecastIp: session.room.chromecastIp,
    roomNumber: session.room.roomNumber,
  };
});

app.get("/api/sessions/:guestSessionId/authorize-proxy", async (req, reply) => {
  const guestSessionId = (req.params as { guestSessionId: string })
    .guestSessionId;
  const parsed = proxyAuthorizeSchema.safeParse(req.query);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer "))
    return reply.unauthorized("Missing proxy token");
  const token = authHeader.slice("Bearer ".length);

  let payload: GuestProxyJwtPayload;
  try {
    payload = app.jwt.verify<GuestProxyJwtPayload>(token);
  } catch {
    return reply.unauthorized("Invalid proxy token");
  }

  if (
    payload.scope !== "cast:proxy" ||
    payload.sid !== guestSessionId ||
    payload.gdid !== parsed.data.guestDeviceId
  ) {
    return reply.forbidden("Proxy token/session mismatch");
  }

  const session = await prisma.castSession.findUnique({
    where: { guestSessionId },
    include: { room: true },
  });
  if (!session) return reply.notFound("Session not found");
  if (
    session.status !== "ACTIVE" ||
    session.expiresAt.getTime() < Date.now() ||
    session.guestDeviceId !== parsed.data.guestDeviceId
  ) {
    return reply.unauthorized("Session expired or invalid");
  }

  return {
    authorized: true,
    roomNumber: session.room.roomNumber,
    chromecastIp: session.room.chromecastIp,
  };
});

// Landing Page APIs
const landingPageUpdateSchema = z.object({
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

  return landingPage;
});

app.put(
  "/api/landing-page",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const parsed = landingPageUpdateSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    let landingPage = await prisma.hotelLandingPage.findFirst();
    if (!landingPage) {
      landingPage = await prisma.hotelLandingPage.create({
        data: {
          hotelName: "Welcome to Hotel",
          subtitle: "Your Stay Awaits",
          welcomeTitle: "Welcome",
        },
      });
    }

    const updated = await prisma.hotelLandingPage.update({
      where: { id: landingPage.id },
      data: { ...parsed.data, tvNavItems: jsonOrNull(parsed.data.tvNavItems) },
      include: { instructions: { orderBy: { sortOrder: "asc" } } },
    });

    return updated;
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
  name: z.string(),
  description: z.string().optional(),
  category: z.string().optional(),
  sortOrder: z.number().optional(),
  isActive: z.boolean().optional(),
});

const menuItemSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  price: z.string().optional(),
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

  const menu = await prisma.hotelMenu.update({
    where: { id },
    data: parsed.data,
  });
  return menu;
});

app.delete(
  "/api/menus/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    await prisma.hotelMenu.delete({ where: { id } });
    return { message: "Menu deleted" };
  },
);

app.post(
  "/api/menus/:menuId/items",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const menuId = (req.params as { menuId: string }).menuId;
    const parsed = menuItemSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    const item = await prisma.menuItemEntry.create({
      data: { ...parsed.data, menuId },
    });
    return item;
  },
);

app.put(
  "/api/menus/items/:itemId",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const itemId = (req.params as { itemId: string }).itemId;
    const parsed = menuItemSchema.partial().safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    const item = await prisma.menuItemEntry.update({
      where: { id: itemId },
      data: parsed.data,
    });
    return item;
  },
);

app.delete(
  "/api/menus/items/:itemId",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const itemId = (req.params as { itemId: string }).itemId;
    await prisma.menuItemEntry.delete({ where: { id: itemId } });
    return { message: "Menu item deleted" };
  },
);

// Announcements APIs
const announcementSchema = z.object({
  title: z.string(),
  message: z.string(),
  priority: z.string().optional(),
  isActive: z.boolean().optional(),
  backgroundColor: z.string().optional(),
  textColor: z.string().optional(),
});

app.get("/api/announcements", async () => {
  const announcements = await prisma.announcement.findMany({
    where: { isActive: true },
    orderBy: { createdAt: "desc" },
  });
  return announcements;
});

app.post(
  "/api/announcements",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const parsed = announcementSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    const announcement = await prisma.announcement.create({
      data: parsed.data,
    });
    return announcement;
  },
);

app.put(
  "/api/announcements/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const parsed = announcementSchema.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

    const announcement = await prisma.announcement.update({
      where: { id },
      data: parsed.data,
    });
    return announcement;
  },
);

app.delete(
  "/api/announcements/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    await prisma.announcement.delete({ where: { id } });
    return { message: "Announcement deleted" };
  },
);

// Services APIs
const serviceSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  category: z.string().optional(),
  phoneNumber: z.string().optional(),
  email: z.string().email().optional(),
  hours: z.string().optional(),
  iconUrl: z.string().url().optional(),
  sortOrder: z.number().optional(),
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

    const service = await prisma.hotelService.update({
      where: { id },
      data: parsed.data,
    });
    return service;
  },
);

app.delete(
  "/api/services/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    await prisma.hotelService.delete({ where: { id } });
    return { message: "Service deleted" };
  },
);

// Custom Pages APIs
const pageSchema = z.object({
  title: z.string(),
  slug: z.string(),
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

  const page = await prisma.customPage.create({ data: parsed.data });
  return page;
});

app.put("/api/pages/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const parsed = pageSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  const page = await prisma.customPage.update({
    where: { id },
    data: parsed.data,
  });
  return page;
});

app.delete(
  "/api/pages/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    await prisma.customPage.delete({ where: { id } });
    return { message: "Page deleted" };
  },
);

// Schedules APIs
const scheduleSchema = z.object({
  title: z.string(),
  description: z.string().optional(),
  type: z.string().optional(),
  startTime: z.string(),
  endTime: z.string().optional(),
  date: z.string().optional(),
  location: z.string().optional(),
  isActive: z.boolean().optional(),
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
      endTime: parsed.data.endTime ? new Date(parsed.data.endTime) : undefined,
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

    const schedule = await prisma.schedule.update({
      where: { id },
      data: {
        ...parsed.data,
        startTime: new Date(parsed.data.startTime),
        endTime: parsed.data.endTime
          ? new Date(parsed.data.endTime)
          : undefined,
        date: parsed.data.date ? new Date(parsed.data.date) : undefined,
      },
    });
    return schedule;
  },
);

app.delete(
  "/api/schedules/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    await prisma.schedule.delete({ where: { id } });
    return { message: "Schedule deleted" };
  },
);

// Media Gallery APIs
const mediaSchema = z.object({
  title: z.string(),
  description: z.string().optional(),
  url: z.string().url(),
  type: z.string().optional(),
  category: z.string().optional(),
  sortOrder: z.number().optional(),
});

// Every column but the BIGINT bytes, which JSON can't carry.
const linkSelect = { id: true, title: true, description: true, url: true, type: true, category: true, isActive: true, sortOrder: true, uploaded: true, fileName: true, mime: true, posterId: true, createdAt: true, updatedAt: true } as const;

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

  const media = await prisma.mediaGallery.create({ data: parsed.data });
  return media;
});

app.put("/api/media/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
  const id = (req.params as { id: string }).id;
  const parsed = mediaSchema.safeParse(req.body);
  if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));

  // Link rows only: uploaded files are managed through /api/library.
  const { count } = await prisma.mediaGallery.updateMany({ where: { id, uploaded: false }, data: parsed.data });
  if (!count) return reply.notFound("This item no longer exists. Reload to see the latest.");
  return prisma.mediaGallery.findUnique({ where: { id }, select: linkSelect });
});

app.delete(
  "/api/media/:id",
  { preHandler: requirePermission("content.manage") },
  async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const { count } = await prisma.mediaGallery.deleteMany({ where: { id, uploaded: false } });
    if (!count) return reply.notFound("This item no longer exists. Reload to see the latest.");
    return { message: "Media deleted" };
  },
);

setInterval(async () => {
  const now = new Date();
  await prisma.castSession.updateMany({
    where: { status: "ACTIVE", expiresAt: { lt: now } },
    data: { status: "EXPIRED", endedAt: now },
  });
}, cleanupIntervalSeconds * 1000);

ensureBootstrapAdmin(app.users, adminUsername, adminPassword)
  .then((created) => {
    if (created) app.log.info(`Created the first Administrator account "${adminUsername}"`);
  })
  .then(() => app.listen({ port, host: "0.0.0.0" }))
  .then(() => {
    portalSettings(app).then((s) => seedIfEmpty(app.tv, app.log, s.networkName)).catch((err) => app.log.error(err, "Could not seed TV classes"));
    app.localInfo.start(app.log);
    // Push the allowlist straight away: portal-service blocks everyone until it gets one.
    void app.reconciler.runOnce();
    app.reconciler.start();
    if (process.env.NODE_ENV !== "test") {
      iptvHealth.start();
      void app.pmsSync.runOnce();
      app.pmsSync.start();
    }
  })
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
