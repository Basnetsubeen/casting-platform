import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { publicFeed } from "../iptv/guide-source.js";
import { zodMessage } from "../zod-message.js";
import { wmoText } from "./providers.js";
import type { LocalInfo, LocalInfoSettings } from "./service.js";

declare module "fastify" {
  interface FastifyInstance {
    localInfo: LocalInfo;
  }
}

// undefined or blank keeps the stored key; null removes it.
const key = z.string().max(300).nullable().optional();
const settingsBody = z
  .object({
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
    units: z.enum(["celsius", "fahrenheit"]),
    airportIata: z.string().regex(/^[A-Za-z]{3}$/, "Airport code is 3 letters").nullable(),
    flightsVia: z.enum(["rapidapi", "apimarket"]),
    clocks: z.array(z.string().max(64).refine((v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } }, "Choose cities from the list")).max(6, "Six cities is the most").optional(),
    news: z.array(z.string().trim().max(500).refine(publicFeed, "A news feed is a public address that starts with https:// and has no ? in it")).max(3, "Three news feeds is the most").optional(),
    weatherKey: key,
    flightsKey: key,
  })
  .refine((b) => (b.latitude === null) === (b.longitude === null), "Enter both latitude and longitude");
const coord = (max: number) => z.string().trim().min(1, "Enter the hotel location").pipe(z.coerce.number<string>().min(-max).max(max));
const nearQuery = z.object({ lat: coord(90), lon: coord(180) });
// Each Check now is a paid flights call.
const CHECK_EVERY = 60_000;

function nextKey(input: string | null | undefined, stored: string | undefined) {
  if (input === null) return undefined;
  return input?.trim() || stored;
}

export function registerLocalInfoRoutes(app: FastifyInstance) {
  const svc = () => app.localInfo;
  let lastCheck = 0;

  /** Settings as the console sees them: keys become booleans. */
  const view = (s: LocalInfoSettings) => ({
    latitude: s.latitude,
    longitude: s.longitude,
    units: s.units,
    airportIata: s.airportIata,
    clocks: s.clocks,
    news: s.news,
    airport: svc().airport(s.airportIata),
    flightsVia: s.flightsVia,
    weatherKeySet: Boolean(s.weatherKey),
    flightsKeySet: Boolean(s.flightsKey),
  });

  app.get("/api/tv/local-info", async (_req, reply) => {
    reply.header("Cache-Control", "public, max-age=30");
    return svc().snapshot();
  });

  app.get("/api/local-info/settings", { preHandler: requirePermission("config.manage") }, async () => view(await svc().settings()));

  app.put("/api/local-info/settings", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    const b = parsed.data;
    const iata = b.airportIata?.toUpperCase() ?? null;
    if (iata && svc().hasAirports() && !svc().airport(iata)) return reply.badRequest("Unknown airport code");
    const prev = await svc().settings();
    const next: LocalInfoSettings = {
      latitude: b.latitude,
      longitude: b.longitude,
      units: b.units,
      airportIata: iata,
      flightsVia: b.flightsVia,
      clocks: b.clocks ? [...new Set(b.clocks)] : prev.clocks,
      news: b.news ? [...new Set(b.news)] : prev.news,
    };
    const wk = nextKey(b.weatherKey, prev.weatherKey);
    const fk = nextKey(b.flightsKey, prev.flightsKey);
    if (wk) next.weatherKey = wk;
    if (fk) next.flightsKey = fk;
    await svc().saveSettings(next);
    svc().refreshCleared(req.log);
    return view(next);
  });

  app.get("/api/local-info/place", { preHandler: requirePermission("system.view") }, async () => { const at = await svc().place(); return { place: at && { ...at, ...(at.weather && { weather: { ...at.weather, text: wmoText(at.weather.code) } }) } }; });

  app.get("/api/local-info/towns", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const q = z.object({ q: z.string().trim().min(2, "Type at least two letters").max(60) }).safeParse(req.query);
    return q.success ? svc().towns(q.data.q) : reply.badRequest(zodMessage(q.error));
  });

  app.get("/api/local-info/airports", { preHandler: requirePermission("config.manage") }, async (req, reply) => {
    const parsed = nearQuery.safeParse(req.query);
    if (!parsed.success) return reply.badRequest(zodMessage(parsed.error));
    return svc().nearest(parsed.data.lat, parsed.data.lon);
  });

  // Fetch them all now, so staff see straight away whether the location and key work.
  app.post("/api/local-info/refresh", { preHandler: requirePermission("config.manage") }, async (_req, reply) => {
    if (Date.now() - lastCheck < CHECK_EVERY) return reply.code(429).send({ statusCode: 429, error: "Too Many Requests", message: "Checked less than a minute ago — try again shortly" });
    lastCheck = Date.now();
    const outcome = (p: Promise<boolean>) => p.then((ran) => (ran ? "ok" : "not set up"), (err: Error) => err.message);
    const [weather, flights, news] = await Promise.all([outcome(svc().refreshWeather()), outcome(svc().refreshFlights()), outcome(svc().refreshNews())]);
    return { weather, flights, news };
  });
}
