import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { X509Certificate } from "node:crypto";
import { mapLimit } from "./net.js";

/**
 * Talks to the hotel's own Wi-Fi controller, over the interface its maker publishes:
 * Meraki Dashboard API v1 (developer.cisco.com/meraki/api-v1) and UniFi Network API (developer.ui.com/network).
 * Read on 2027-01-02. Tried against stand-ins built from those pages, not against real equipment.
 */
export type Band = "2.4" | "5" | "6";
/** What is not said stays null. It is never taken for good. */
export type Radio = { band: Band; channel: number | null; width: number | null; power: number | null; /** Per cent of the time the air is in use, and the part that isn't Wi-Fi. */ busy: number | null; other: number | null; /** Per cent sent again. */ retries: number | null };
export type Point = { id: string; name: string; model: string; online: boolean | null; phones: number | null; radios: Radio[] };
export type Stranger = { id: string; name: string; bssids: string[]; channels: number[]; at: number; maker: string; /** On a hotel cable. */ plugged: boolean; /** Uses the hotel's name or address. */ copies: boolean; /** The access points that hear it, loudest first. */ near: string[] };
export type Air = { points: Point[]; /** Null when this brand doesn't say. */ strangers: Stranger[] | null };
export type Place = { id: string; name: string };
export type Login = { kind: "meraki"; key: string } | { kind: "unifi"; key: string; address: string; port: number; /** SHA-256 of the one certificate it may show. */ print?: string };
export const CAN = { meraki: { change: true, strangers: true }, unifi: { change: false, strangers: false } } as const;

/** Said to staff as it is. `wait` is how long the controller asked us to stay away. */
export class ControllerError extends Error { constructor(message: string, readonly status = 0, readonly wait = 0) { super(message); } }

const MAX_BODY = 16 * 1024 * 1024, TIMEOUT = 20_000, PAGES = 50;
const text = (v: unknown, most = 120) => (typeof v === "string" ? v : "").replace(/[\p{Cc}\p{Cf}\uFFFD]/gu, " ").replace(/\s+/g, " ").trim().slice(0, most);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const share = (v: unknown) => { const n = num(v); return n === null || n < 0 || n > 100 ? null : Math.round(n); };
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
const obj = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
const bandOf = (v: unknown): Band | null => { const s = String(v); return s === "2.4" || s === "5" || s === "6" ? s : null; };

type Answer = { status: number; body: unknown; headers: http.IncomingHttpHeaders };
function call(url: URL, method: string, headers: Record<string, string>, body?: unknown, trust?: https.RequestOptions): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = body === undefined ? undefined : JSON.stringify(body), failed = (e: NodeJS.ErrnoException) => reject(new ControllerError(
      e.code === "PIN" || /certificate|self.signed|CERT/i.test(e.code + " " + e.message) ? "The controller showed another certificate than the one you accepted. If it was renewed, connect it again." : e.message === "slow" ? "The Wi-Fi controller took too long to answer." : "The Wi-Fi controller can’t be reached."));
    const req = (url.protocol === "https:" ? https : http).request(url, { method, agent: false, signal: AbortSignal.timeout(TIMEOUT), ...trust, headers: { accept: "application/json", "user-agent": "aurora-gateway", ...headers, ...(sent && { "content-type": "application/json", "content-length": String(Buffer.byteLength(sent)) }) } }, (res) => {
      const parts: Buffer[] = []; let size = 0;
      res.on("data", (d: Buffer) => { if ((size += d.length) > MAX_BODY) req.destroy(Error("large")); else parts.push(d); });
      res.on("error", failed);
      res.on("end", () => { let found: unknown = null; try { found = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { /* Not JSON: the status decides. */ } resolve({ status: res.statusCode ?? 0, body: found, headers: res.headers }); });
    });
    req.on("error", (e) => failed(e.name === "AbortError" || e.name === "TimeoutError" ? Error("slow") : e));
    req.end(sent);
  });
}
function checked(a: Answer, writing = false): unknown {
  if (a.status >= 200 && a.status < 300 && a.body !== null) return a.body;
  if (a.status === 401) throw new ControllerError("The Wi-Fi controller doesn’t accept this key. Make a new one and enter it here.", 401);
  if (a.status === 403) throw new ControllerError(writing ? "This key may not change access points. Use one with permission to change them." : "This key may not read that. Check what its owner may see.", 403);
  if (a.status === 429) throw new ControllerError("The Wi-Fi controller gets too many questions. Reading again shortly.", 429, Math.min(Math.max(Number(a.headers["retry-after"]) || 60, 1), 3600) * 1000);
  throw new ControllerError(`The Wi-Fi controller answered with an error (${a.status || "no answer"}).`, a.status);
}

export interface Controller {
  places(): Promise<Place[]>;
  read(place: string): Promise<Air>;
  /** The channel set by hand now, null when the controller chooses, and a way to set it. */
  radio?(point: string, band: Band, now: number | null): Promise<{ index: string; channel: number | null }>;
  tune?(point: string, index: string, channel: number | null): Promise<void>;
}

const same = (s: string) => s.toLowerCase().replace(/\s+/g, "");
export function meraki(key: string, base = "https://api.meraki.com"): Controller {
  const home = new URL(base), headers = { authorization: "Bearer " + key };
  /** Meraki sends questions on to the server that holds the organisation. The key never goes to anyone else. */
  const own = (to: string, from: URL) => {
    const url = new URL(to, from);
    if (url.protocol !== home.protocol || !(url.host === home.host || (home.host === "api.meraki.com" && url.host.endsWith(".meraki.com")))) throw new ControllerError("The Wi-Fi controller sent us to another server, so nothing was asked there.");
    return url;
  };
  const ask = async (url: URL, method = "GET", body?: unknown) => {
    for (let hop = 0; hop < 4; hop++) {
      const a = await call(url, method, headers, body), to = a.headers.location;
      if (!(a.status >= 300 && a.status < 400 && to)) return { body: checked(a, method !== "GET"), headers: a.headers, url };
      url = own(to, url);
    }
    throw new ControllerError("The Wi-Fi controller keeps sending us on.");
  };
  const path = (p: string, q: Record<string, string> = {}) => { const u = new URL("/api/v1" + p, home); for (const [k, v] of Object.entries(q)) u.searchParams.append(k, v); return u; };
  const all = async (first: URL) => {
    const found: Record<string, unknown>[] = [];
    for (let url: URL | null = first, page = 0; url; page++) {
      if (page === PAGES) throw new ControllerError("The Wi-Fi controller’s list is too long to read.");
      const a = await ask(url), next = String(a.headers.link ?? "").split(",").map((l) => /^\s*<([^>]+)>\s*;.*\brel="?next"?/.exec(l)?.[1]).find(Boolean);
      found.push(...list(Array.isArray(a.body) ? a.body : obj(a.body).items));
      url = next ? own(next, a.url) : null;
    }
    return found;
  };
  const split = (place: string) => place.split("/") as [string, string];
  return {
    async places() {
      const orgs = (await all(path("/organizations"))).filter((o) => obj(o.api).enabled !== false), found: Place[] = [];
      for (const o of orgs.slice(0, 50)) for (const n of await all(path(`/organizations/${encodeURIComponent(String(o.id))}/networks`))) if (Array.isArray(n.productTypes) && n.productTypes.includes("wireless")) found.push({ id: `${o.id}/${n.id}`, name: text(n.name) || String(n.id) });
      return found;
    },
    async read(place) {
      const [org, network] = split(place), at = `/organizations/${org}`, only = { "networkIds[]": network };
      const [radios, states, phones, use, marshal] = await Promise.all([
        all(path(at + "/wireless/ssids/statuses/byDevice", { ...only, perPage: "500" })), all(path(at + "/devices/availabilities", { ...only, "productTypes[]": "wireless", perPage: "1000" })),
        all(path(at + "/wireless/clients/overview/byDevice", { ...only, perPage: "1000" })), all(path(at + "/wireless/devices/channelUtilization/byDevice", { ...only, timespan: "600", interval: "600" })),
        all(path(`/networks/${network}/wireless/airMarshal`, { timespan: "3600" })),
      ]);
      const by = <T>(rows: Record<string, unknown>[], of: (r: Record<string, unknown>) => T) => new Map(rows.map((r) => [String(r.serial), of(r)]));
      const sets = by(radios, (r) => list(r.basicServiceSets)), busy = by(use, (r) => list(r.byBand)), count = by(phones, (r) => num(obj(obj(r.counts).byStatus).online));
      const points = states.filter((s) => s.productType === undefined || s.productType === "wireless").map((s): Point => {
        const id = String(s.serial), found = new Map<Band, Radio>();
        for (const set of sets.get(id) ?? []) {
          const r = obj(set.radio), band = bandOf(r.band);
          if (!band || found.has(band) || r.isBroadcasting === false) continue;
          const u = obj((busy.get(id) ?? []).find((b) => bandOf(b.band) === band));
          found.set(band, { band, channel: num(r.channel), width: num(r.channelWidth), power: num(r.power), busy: share(obj(u.total).percentage), other: share(obj(u.nonWifi).percentage), retries: null });
        }
        return { id, name: text(s.name) || id, model: text(s.model), online: s.status === "offline" ? false : s.status === "online" || s.status === "alerting" ? true : null, phones: count.get(id) ?? null, radios: [...found.values()].sort((a, b) => Number(a.band) - Number(b.band)) };
      });
      const everySet = [...sets.values()].flat(), ours = new Set(everySet.map((s) => String(s.bssid).toLowerCase())), names = new Set(everySet.map((s) => same(text(obj(s.ssid).name))).filter(Boolean)), called = new Map(points.map((p) => [p.id, p.name]));
      const strangers = marshal.flatMap((m): Stranger[] => {
        const sets = list(m.bssids).map((b) => ({ id: String(b.bssid).toLowerCase(), heard: list(b.detectedBy) })).filter((b) => !ours.has(b.id));
        if (!sets.length) return [];
        const heard = new Map<string, number>();
        for (const h of sets.flatMap((b) => b.heard)) heard.set(String(h.device), Math.max(heard.get(String(h.device)) ?? -Infinity, num(h.rssi) ?? -Infinity));
        const bssids = sets.map((b) => b.id).sort(), name = text(m.ssid, 64), ints = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n)) : []);
        return [{ id: bssids[0], name, bssids, channels: ints(m.channels), at: (num(m.lastSeen) ?? 0) * 1000, maker: text(Array.isArray(m.manufacturers) ? m.manufacturers[0] : ""), plugged: Array.isArray(m.wiredMacs) && m.wiredMacs.length > 0, copies: names.has(same(name)) || (Array.isArray(m.types) && m.types.includes("spoof")),
          near: [...heard].sort((a, b) => b[1] - a[1]).flatMap(([id]) => called.get(id) ?? []).slice(0, 5) }];
      });
      return { points, strangers };
    },
    async radio(point, band, now) {
      const all = list(obj((await ask(path(`/devices/${encodeURIComponent(point)}/wireless/radio/overrides`))).body).radios).filter((r) => bandOf(r.band) === band && typeof r.index === "string");
      // An access point can have two radios on one band. The one that is on this channel is meant.
      const r = all.find((x) => x.channel === now) ?? (all.length === 1 ? all[0] : undefined);
      if (!r) throw new ControllerError("The controller doesn’t say which radio that is. Change it in Meraki.");
      return { index: r.index as string, channel: num(r.channel) };
    },
    async tune(point, index, channel) { await ask(path(`/devices/${encodeURIComponent(point)}/wireless/radio/overrides`), "PUT", { radios: [{ index, channel }] }); },
  };
}

/** The certificate a console shows, before anything is said to it. Staff compare it once, and only that one is talked to afterwards. */
export function certificate(address: string, port: number): Promise<{ print: string; pem: string }> {
  return new Promise((resolve, reject) => {
    // Nothing is sent over this connection. It only looks at the certificate.
    const socket = tls.connect({ host: address, port, rejectUnauthorized: false, timeout: 10_000 }), fail = () => { socket.destroy(); reject(new ControllerError("The Wi-Fi controller can’t be reached.")); };
    socket.once("error", fail); socket.once("timeout", fail);
    socket.once("secureConnect", () => { const raw = socket.getPeerCertificate().raw; socket.destroy(); if (!raw) return fail(); const c = new X509Certificate(raw); resolve({ print: c.fingerprint256, pem: c.toString() }); });
  });
}

export function unifi(login: Extract<Login, { kind: "unifi" }>): Controller {
  const root = `https://${login.address}:${login.port}/proxy/network/integration/v1`;
  const ask = async (path: string, trust: https.RequestOptions, q: Record<string, string> = {}) => checked(await call(new URL(root + path + "?" + new URLSearchParams(q)), "GET", { "x-api-key": login.key }, undefined, trust));
  /** The accepted certificate is the only one trusted, in place of a name, because these consoles sign their own. */
  const pin = async (): Promise<https.RequestOptions> => {
    const { print, pem } = await certificate(login.address, login.port);
    if (print !== login.print) throw new ControllerError("The controller showed another certificate than the one you accepted. If it was renewed, connect it again.");
    return { ca: pem, allowPartialTrustChain: true, checkServerIdentity: (_host, cert) => (cert.fingerprint256 === login.print ? undefined : Object.assign(Error("pin"), { code: "PIN" })) } as https.RequestOptions;
  };
  const all = async (path: string, trust: https.RequestOptions) => {
    const found: Record<string, unknown>[] = [];
    for (let page = 0; page < PAGES * 4; page++) {
      const a = obj(await ask(path, trust, { offset: String(found.length), limit: "200" })), data = list(a.data);
      found.push(...data);
      if (!data.length || found.length >= (num(a.totalCount) ?? 0)) return found;
    }
    throw new ControllerError("The Wi-Fi controller’s list is too long to read.");
  };
  return {
    async places() { return (await all("/sites", await pin())).map((s) => ({ id: String(s.id), name: text(s.name) || String(s.id) })); },
    async read(place) {
      const trust = await pin(), at = "/sites/" + encodeURIComponent(place), [devices, clients] = await Promise.all([all(at + "/devices", trust), all(at + "/clients", trust)]), phones = new Map<string, number>();
      for (const c of clients) if (c.type === "WIRELESS") phones.set(String(c.uplinkDeviceId), (phones.get(String(c.uplinkDeviceId)) ?? 0) + 1);
      const points = await mapLimit(devices.filter((d) => Array.isArray(d.features) && d.features.includes("accessPoint")), 5, async (d): Promise<Point> => {
        const id = String(d.id), here = `${at}/devices/${encodeURIComponent(id)}`, online = d.state === "ONLINE" ? true : d.state === "OFFLINE" ? false : null;
        const about = obj(obj(await ask(here, trust)).interfaces), now = online ? obj(obj(await ask(here + "/statistics/latest", trust)).interfaces) : {};
        return { id, name: text(d.name) || id, model: text(d.model), online, phones: online ? phones.get(id) ?? 0 : null, radios: list(about.radios).flatMap((r): Radio[] => {
          const band = bandOf(r.frequencyGHz);
          return band ? [{ band, channel: num(r.channel), width: num(r.channelWidthMHz), power: null, busy: null, other: null, retries: share(list(now.radios).find((x) => bandOf(x.frequencyGHz) === band)?.txRetriesPct) }] : [];
        }) };
      });
      return { points, strangers: null };
    },
  };
}
