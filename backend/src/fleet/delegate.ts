import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { relayTokens } from "../auth.js";
import type { Role } from "../permissions.js";
import type { Outcome } from "./commands.js";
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
  const call = async (role: Role, method: "GET" | "POST" | "PATCH", url: string, payload?: object) => {
    const jti = randomUUID();
    relayTokens.add(jti);
    try {
      const token = app.jwt.sign({ sub: "fleet-relay", username: ("hub:" + actor).slice(0, 80), role, relay: jti }, { expiresIn: 60 });
      const res = await app.inject({ method, url, payload, headers: { authorization: "Bearer " + token } });
      return { status: res.statusCode, body: res.statusCode < 300 ? res.json() : null };
    } finally {
      relayTokens.delete(jti);
    }
  };
  const id = (v: string) => encodeURIComponent(v);
  switch (c.action) {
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
  }
}
