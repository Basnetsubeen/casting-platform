import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { relayTokens } from "../auth.js";
import type { Role } from "../permissions.js";
import type { ReviewItem } from "../review.js";
import type { Outcome } from "./commands.js";
import { runDevice } from "./execute.js";
import type { SiteAction } from "./site-actions.js";

export type SiteOutcome = Outcome & { data?: unknown };
const failed = (outcome: string): SiteOutcome => ({ state: "failed", outcome });
const done = (outcome: string, data?: unknown): SiteOutcome => ({ state: "completed", outcome, ...(data !== undefined ? { data } : {}) });
const mbps = (kbps: number) => Math.round(kbps / 100) / 10;

/**
 * Runs a hub action through this hotel's own route, so its checks, limits and audit apply unchanged.
 * Each call gets a one-request token with the narrowest built-in role that route accepts.
 */
export async function runSite(app: FastifyInstance, c: SiteAction, actor: string): Promise<SiteOutcome> {
  if (process.env.FLEET_DELEGATION_ENABLED !== "1") return failed("This hotel has not turned on actions from the hub.");
  const call = async (role: Role, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object | Buffer) => {
    const jti = randomUUID();
    relayTokens.add(jti);
    try {
      const token = app.jwt.sign({ sub: "fleet-relay", username: ("hub:" + actor).slice(0, 80), role, relay: jti }, { expiresIn: 60 });
      const type = Buffer.isBuffer(payload) ? { "content-type": "application/octet-stream" } : {};
      const res = await app.inject({ method, url, payload, headers: { authorization: "Bearer " + token, ...type } });
      return { status: res.statusCode, body: res.statusCode < 300 && res.body ? res.json() : null };
    } finally {
      relayTokens.delete(jti);
    }
  };
  const id = (v: string) => encodeURIComponent(v);
  switch (c.action) {
    case "device.check":
    case "device.restart": {
      let checks: { id: string; ok: boolean | null }[] | undefined;
      const target = { device: c.device, room: c.room };
      try {
        const outcome = await runDevice(c.action === "device.check" ? { kind: "diagnose", ...target } : { kind: "restart", confirmed: true, ...target }, actor, async (path, post) => {
          const r = await call("FRONT_DESK", post ? "POST" : "GET", "/api/dm" + path);
          if (r.status === 422) return { ok: false };
          if (r.status !== 200) throw Error("Device manager answered " + r.status);
          // Which checks passed, never their wording: it can hold addresses.
          if (path.endsWith("/diagnostics")) checks = (r.body as { checks: { id: string; ok: boolean | null }[] }).checks.map(({ id, ok }) => ({ id, ok }));
          return r.body;
        });
        return checks ? { ...outcome, data: checks } : outcome;
      } catch {
        return failed("Device not found, or the device manager is not answering.");
      }
    }
    case "guests.list": {
      const r = await call("FRONT_DESK", "GET", "/api/wifi/sessions?active=1");
      if (r.status !== 200) return failed("Guest devices unavailable.");
      type Row = { id: string; mac: string; planName: string; downKbps: number; upKbps: number; startedAt: string; expiresAt: string; bytesDown: number; bytesUp: number };
      // Only the last 4 hex digits of a MAC leave the hotel.
      const rows = (r.body as Row[]).slice(0, 500).map((s) => ({
        id: s.id, device: "…" + s.mac.replace(/[^0-9a-f]/gi, "").slice(-4).toUpperCase(), plan: s.planName,
        downKbps: s.downKbps, upKbps: s.upKbps, since: s.startedAt, until: s.expiresAt,
        bytes: Number(s.bytesDown) + Number(s.bytesUp),
      }));
      return done(`${rows.length} guest ${rows.length === 1 ? "device" : "devices"} online.`, rows);
    }
    case "guests.speed": {
      const r = await call("FRONT_DESK", "PATCH", "/api/wifi/sessions/" + id(c.session), { downKbps: c.downKbps, upKbps: c.upKbps });
      if (r.status === 404) return failed("That device has disconnected.");
      return r.status === 200 ? done(`Speed set to ${mbps(c.downKbps)} down, ${mbps(c.upKbps)} up (Mbps).`) : failed("Speed change rejected.");
    }
    case "codes.list": {
      const [codes, plans] = await Promise.all([call("FRONT_DESK", "GET", "/api/wifi/codes"), call("FRONT_DESK", "GET", "/api/wifi/plans")]);
      if (codes.status !== 200 || plans.status !== 200) return failed("Access codes unavailable.");
      type Code = { id: string; code: string; kind: string; planName: string; status: string; expiresAt: string | null; note: string | null; devicesOnline: number; createdAt: string };
      type Plan = { id: string; name: string; isFreePlan?: boolean };
      const rows = (codes.body as Code[]).slice(0, 200).map(({ id, code, kind, planName, status, expiresAt, note, devicesOnline, createdAt }) =>
        ({ id, code, kind, plan: planName, status, expiresAt, note, devicesOnline, createdAt }));
      return done(`${rows.length} access codes.`, { codes: rows, plans: (plans.body as Plan[]).map(({ id, name }) => ({ id, name })) });
    }
    case "codes.create": {
      const { action: _, ...body } = c;
      const r = await call("FRONT_DESK", "POST", "/api/wifi/codes", body);
      if (r.status !== 201) return failed("The hotel rejected these code settings.");
      const made = (r.body as { id: string; code: string }[]).map(({ id, code }) => ({ id, code }));
      return done(`Created ${made.length} access ${made.length === 1 ? "code" : "codes"}.`, made);
    }
    case "codes.revoke": {
      const r = await call("FRONT_DESK", "POST", "/api/wifi/codes/" + id(c.code) + "/revoke");
      if (r.status === 404) return failed("Code not found.");
      return r.status === 200 ? done("Code revoked.") : failed("Revoke rejected.");
    }
    case "devices.list": {
      const r = await call("IT_TECHNICIAN", "GET", "/api/wifi/allowed-devices");
      return r.status === 200 ? done(`${(r.body as unknown[]).length} allowed devices.`, devicesOut(r.body)) : failed("Allowed devices unavailable.");
    }
    case "devices.add": {
      const r = await call("IT_TECHNICIAN", "POST", "/api/wifi/allowed-devices", c.device);
      if (r.status === 409) return failed("That device is already on the list.");
      if (r.status !== 201) return failed("The hotel rejected this device. Check the IP is on the guest network.");
      const list = await call("IT_TECHNICIAN", "GET", "/api/wifi/allowed-devices");
      return done("Device added. It goes online within a minute.", devicesOut(list.body));
    }
    case "devices.remove": {
      const r = await call("IT_TECHNICIAN", "DELETE", "/api/wifi/allowed-devices/" + id(c.device));
      if (r.status === 404) return failed("That device was already removed.");
      if (r.status !== 204) return failed("Remove rejected.");
      const list = await call("IT_TECHNICIAN", "GET", "/api/wifi/allowed-devices");
      return done("Device removed.", devicesOut(list.body));
    }
    case "review.list": {
      const { items, missing } = await waitingFor(call);
      const waits = items.filter((i) => !i.settled).length;
      return done(waits ? `${waits} waiting for a decision.` : "Nothing is waiting.", { missing, items: items.map(reviewOut) });
    }
    case "review.decide": {
      const item = (await waitingFor(call)).items.find((i) => reviewId(i) === c.item);
      if (!item) return failed("This is already settled. Refresh the list.");
      const r = await call(REVIEWERS[item.source], "POST", "/api/ops/review/" + item.source, { id: item.id, choice: c.choice, note: c.note });
      if (r.status !== 204) return failed(r.status === 409 || r.status === 404 ? "This is already settled. Refresh the list." : "The hotel could not do that now.");
      return done("Decided.", { missing: [], items: (await waitingFor(call)).items.map(reviewOut) });
    }
    case "media.upload": {
      // Goes into the hotel's media library, which checks the file really is an image.
      const bytes = Buffer.from(c.dataBase64, "base64");
      const start = await call("CONTENT_EDITOR", "POST", "/api/library/uploads", { name: c.name, size: bytes.length });
      if (start.status !== 201) return failed("The hotel refused this image.");
      const upload = "/api/library/uploads/" + id((start.body as { id: string }).id);
      if ((await call("CONTENT_EDITOR", "PUT", upload + "?offset=0", bytes)).status !== 200) return failed("The image did not reach the hotel. Try again.");
      const end = await call("CONTENT_EDITOR", "POST", upload + "/finish", { title: c.name });
      if (end.status !== 201) return failed("The hotel could not read this image. Use a JPEG, PNG or WebP.");
      return done("Image uploaded. Save to use it.", { url: (end.body as { item: { url: string } }).item.url });
    }
    case "portal.image": {
      const asset = await call("IT_TECHNICIAN", "POST", "/api/wifi/assets", { mime: c.mime, dataBase64: c.dataBase64 });
      if (asset.status !== 201) return failed("The hotel refused this image.");
      const key = c.slot === "logo" ? "logoAssetId" : "backgroundAssetId";
      const r = await call("IT_TECHNICIAN", "PUT", "/api/wifi/portal", { [key]: (asset.body as { id: string }).id });
      return r.status === 200 ? done(c.slot === "logo" ? "Guest page logo updated." : "Guest page background updated.", pick(r.body, portalKeys)) : failed("The hotel rejected this image.");
    }
    case "cast.get": {
      const r = await call("CONTENT_EDITOR", "GET", "/api/landing-page");
      return r.status === 200 ? done("Casting page loaded.", pick(r.body, castKeys)) : failed("Casting page unavailable.");
    }
    case "cast.save": {
      const r = await call("CONTENT_EDITOR", "PUT", "/api/landing-page", c.changes);
      return r.status === 200 ? done("Casting page saved.", pick(r.body, castKeys)) : failed("The hotel rejected these casting page changes.");
    }
    case "portal.get": {
      const r = await call("IT_TECHNICIAN", "GET", "/api/wifi/portal");
      return r.status === 200 ? done("Guest page loaded.", pick(r.body, portalKeys)) : failed("Guest page unavailable.");
    }
    case "portal.save": {
      const r = await call("IT_TECHNICIAN", "PUT", "/api/wifi/portal", c.changes);
      return r.status === 200 ? done("Guest page saved.", pick(r.body, portalKeys)) : failed("The hotel rejected these guest page changes.");
    }
    case "tv.get": {
      const tv = await tvDesign(call);
      return tv ? done("TV design loaded.", tv) : failed("TV design unavailable.");
    }
    case "tv.theme": {
      // Edits the draft then publishes it, so a draft head office left unpublished is never pushed live.
      const t = (await tvRows(call, "themes"))?.find((x) => x.id === c.theme);
      if (!t) return failed("That TV theme no longer exists.");
      if (t.hasDraft) return failed("This theme has unpublished changes. Ask central operations to publish or discard them first.");
      return publish(call, "themes", t, { ...t.draft, logoUrl: c.logoUrl, backgroundImageUrl: c.backgroundImageUrl }, "TV images updated.");
    }
    case "tv.icons": {
      const k = (await tvRows(call, "classes"))?.find((x) => x.id === c.class);
      if (!k) return failed("That TV layout no longer exists.");
      if (k.hasDraft) return failed("This layout has unpublished changes. Ask central operations to publish or discard them first.");
      const tiles = k.draft.tiles as { id: string; icon: string }[];
      if (Object.keys(c.icons).some((id) => !tiles.some((t) => t.id === id))) return failed("The TV layout changed. Reload and try again.");
      return publish(call, "classes", k, { ...k.draft, tiles: tiles.map((t) => ({ ...t, icon: c.icons[t.id] ?? t.icon })) }, "TV icons updated.");
    }
  }
}

type Call = (role: Role, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) => Promise<{ status: number; body: unknown }>;
type TvRow = { id: string; name: string; version: number; hasDraft: boolean; draft: Record<string, unknown> };
const castKeys = ["hotelName", "subtitle", "welcomeTitle", "welcomeMessage", "logoUrl", "backgroundImageUrl", "heroImageUrl", "tvBackgroundImageUrl", "primaryColor", "secondaryColor", "websiteUrl"];
const portalKeys = ["hotelName", "headline", "welcomeText", "helpText", "brandColor"];
const pick = (body: unknown, keys: string[]) => Object.fromEntries(keys.map((k) => [k, (body as Record<string, unknown>)[k] ?? null]));

async function tvRows(call: Call, kind: "themes" | "classes") {
  const r = await call("CONTENT_EDITOR", "GET", "/api/tv/" + kind);
  return r.status === 200 ? (r.body as TvRow[]) : undefined;
}

async function tvDesign(call: Call) {
  const [themes, classes] = await Promise.all([tvRows(call, "themes"), tvRows(call, "classes")]);
  if (!themes || !classes) return undefined;
  return {
    themes: themes.map((t) => ({ id: t.id, name: t.name, logoUrl: t.draft.logoUrl ?? null, backgroundImageUrl: t.draft.backgroundImageUrl ?? null, pending: t.hasDraft })),
    classes: classes.map((k) => ({ id: k.id, name: k.name, pending: k.hasDraft,
      tiles: (k.draft.tiles as { id: string; label: string; icon: string }[]).map(({ id, label, icon }) => ({ id, label, icon })) })),
  };
}

async function publish(call: Call, kind: "themes" | "classes", row: TvRow, draft: object, ok: string): Promise<SiteOutcome> {
  const url = "/api/tv/" + kind + "/" + encodeURIComponent(row.id);
  const saved = await call("CONTENT_EDITOR", "PUT", url, { version: row.version, draft });
  if (saved.status === 409) return failed("Someone else changed this at the same time. Reload and try again.");
  if (saved.status !== 200) return failed("The hotel rejected this TV change.");
  const live = await call("CONTENT_EDITOR", "POST", url + "/publish", { version: (saved.body as TvRow).version });
  if (live.status !== 200) return failed("Saved as a draft, but the hotel could not publish it. Ask central operations.");
  return done(ok, await tvDesign(call));
}

// Hotel equipment, not guest data, so the full MAC is shown to the staff who manage it.
const devicesOut = (body: unknown) => ((body ?? []) as Record<string, unknown>[]).map(({ id, name, kind, mac, ip, downKbps, upKbps }) => ({ id, name, kind, mac, ip, downKbps, upKbps }));

/** Which built-in role may answer for each product. A held sign-in is only ever answered at the hotel, so a stolen hub account can't let anyone in. */
const REVIEWERS: Record<string, Role> = { security: "IT_TECHNICIAN", casting: "IT_TECHNICIAN", iptv: "CONTENT_EDITOR" };
type Waiting = ReviewItem & { source: string };
async function waitingFor(call: Call) {
  const answers = await Promise.all((["IT_TECHNICIAN", "CONTENT_EDITOR"] as const).map(async (role) => ({ role, ...(await call(role, "GET", "/api/ops/review")) })));
  if (answers.some((a) => a.status !== 200)) throw Error("Review unavailable");
  const all = answers.map((a) => ({ role: a.role, ...(a.body as { items: Waiting[]; missing: string[] }) }));
  return { items: all.flatMap((a) => a.items.filter((i) => REVIEWERS[i.source] === a.role)), missing: all.flatMap((a) => a.missing) };
}
/** The hotel's own id holds a hardware address, so the hub gets a fingerprint of it. */
const reviewId = (i: Waiting) => createHash("sha256").update([i.source, i.id, i.at].join("/")).digest("hex").slice(0, 16);
const SHARED = ["Network", "Room", "Restarted", "Hidden for", "Backup source", "What it did", "Last tried"];
const bare = (v: string) => v.replace(/(?:[0-9a-f]{2}:){5}[0-9a-f]{2}/gi, "a device").replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "an address");
const reviewOut = (i: Waiting) => ({
  id: reviewId(i), product: i.product, title: bare(i.title), detail: bare(i.detail), at: i.at, level: i.level, choices: i.choices, settled: !!i.settled,
  facts: i.facts.flatMap((f) => f.label === "Hardware address" ? [{ label: f.label, value: "…" + f.value.replace(/[^0-9a-f]/gi, "").slice(-4).toUpperCase() }] : SHARED.includes(f.label) ? [{ label: f.label, value: bare(f.value) }] : []),
});
