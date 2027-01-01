import { credentialVersion } from "./auth.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { MfaTicket } from "./auth.js";
import { seal, unseal } from "./mfa.js";
import { nonceOf, starting } from "./staff-devices.js";
import type { StaffSignIns } from "./fleet/staff-devices.js";
import { b64url, OidcClient, pkce, type Claims, type FetchFn, type Provider, type ProviderId } from "./oidc.js";

const COOKIE = "fleet_sso";
const STATE_AAD = "sso-state";
const STATE_TTL_MS = 10 * 60_000;
/** Encrypted into `state`, so the hub keeps nothing between the two requests. */
type State = { p: ProviderId; n: string; v: string; b: string; exp: number;
  /** Not for the hub: someone adds their own phone at this hotel, with this browser's key. */
  d?: { site: string; key: string; salt: string } };

const callbackQuery = z.object({
  code: z.string().min(1).max(4096).optional(),
  state: z.string().min(1).max(4096).optional(),
  error: z.string().max(200).optional(),
});

/**
 * Work directory sign-in for the hub. Success ends at `/fleet#sso=<ticket>`, which still needs
 * an authenticator code; failure ends at `/fleet#sso_error=<reason>`. Fragments never reach a server.
 */
export function registerSsoRoutes(
  app: FastifyInstance,
  o: { providers: Provider[]; mfaKey: Buffer; publicUrl: string; siteKey?:string; fetchFn?: FetchFn; devices?: StaffSignIns },
) {
  const clients = new Map(o.providers.map((p) => [p.id, new OidcClient(p, o.fetchFn)]));
  const redirectUri = `${o.publicUrl}/casting-api/api/auth/sso/callback`;
  const secure = o.publicUrl.startsWith("https:");
  const cookie = (value: string, maxAge: number) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  const back = (reply: FastifyReply, fragment: string, site?: string) =>
    reply.header("set-cookie", cookie("", 0)).redirect(`${o.publicUrl}/${site ? `device?site=${site}` : "fleet"}#${fragment}`);
  // The state is bound to the browser that started, so a captured sign-in link can't be finished elsewhere.
  const binding = (value: string) => createHash("sha256").update(value).digest("base64url");
  const browserOf = (req: FastifyRequest) =>
    req.headers.cookie?.split(";").map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const audit = (username: string, status: number) =>
    app.users
      .addAudit({ username, method: "GET", route: "/api/auth/sso/callback", target: null, status })
      .catch((error) => app.log.error({ error }, "could not write audit event"));

  app.get("/api/auth/sso", async (_req,reply) => reply.header("cache-control","no-store").send({ ...(o.siteKey?{siteKey:o.siteKey}:{}),providers: o.providers.map((p) => ({ id: p.id, label: p.label })) }));

  const start=async (req:FastifyRequest, reply:FastifyReply) => {
    const client = clients.get((req.params as { provider: string }).provider as ProviderId);
    if (!client) return reply.notFound("Unknown sign-in provider");
    const browser = b64url(randomBytes(32));
    const { verifier, challenge } = pkce();
    const device = req.method === "POST" && req.body ? starting.safeParse(req.body) : undefined;
    if (device && (!device.success || !o.devices)) return reply.badRequest("Open the link from your hotel again.");
    const d = device?.data && { ...device.data, salt: b64url(randomBytes(16)) };
    const nonce = d ? nonceOf(d.site, d.key, d.salt) : b64url(randomBytes(16));
    const state: State = { p: client.provider.id, n: nonce, v: verifier, b: binding(browser), exp: Date.now() + STATE_TTL_MS, ...(d && { d }) };
    let url: string;
    try {
      url = await client.authorizeUrl({ redirectUri, nonce, challenge, state: seal(o.mfaKey, STATE_AAD, Buffer.from(JSON.stringify(state))) });
    } catch (error) {
      req.log.error({ provider: client.provider.id, reason: (error as Error).message }, "sign-in provider unavailable");
      return d ? reply.code(502).send({ message: `${client.provider.label} can’t be reached right now. Try again in a few minutes.` }) : back(reply, "sso_error=unavailable");
    }
    reply.header("set-cookie",cookie(browser, STATE_TTL_MS / 1000));
    return req.method==="POST"?reply.send({url}):reply.redirect(url);
  };
  if(!o.siteKey)app.get("/api/auth/sso/:provider/start",start);
  app.post("/api/auth/sso/:provider/start",start);

  app.get("/api/auth/sso/callback", async (req, reply) => {
    const q = callbackQuery.safeParse(req.query);
    if (!q.success || !q.data.state) return back(reply, "sso_error=failed");
    let state: State;
    try {
      state = JSON.parse(unseal(o.mfaKey, STATE_AAD, q.data.state).toString()) as State;
    } catch {
      return back(reply, "sso_error=failed");
    }
    const browser = browserOf(req), at = state.d?.site;
    if (!browser || binding(browser) !== state.b || state.exp < Date.now()) return back(reply, "sso_error=expired", at);
    if (q.data.error || !q.data.code) return back(reply, "sso_error=cancelled", at);
    const client = clients.get(state.p);
    if (!client) return back(reply, "sso_error=failed", at);

    let claims: Claims & { token: string };
    try {
      claims = await client.exchange({ code: q.data.code, verifier: state.v, redirectUri, nonce: state.n });
    } catch (error) {
      req.log.warn({ provider: state.p, reason: (error as Error).message }, "sign-in rejected");
      return back(reply, "sso_error=failed", at);
    }
    if (state.d) {
      const { site, key, salt } = state.d, ticket = o.devices!.add(site, { provider: state.p, token: claims.token, key, salt });
      // Signed in with the company, and nothing more: this opens no door at the hub.
      await app.users.addAudit({ username: claims.email ?? claims.login ?? `${state.p} account`, method: "POST", route: "/api/device", target: `/api/fleet/hotels/${site}/staff-device`, status: ticket ? 202 : 503 }).catch((error) => app.log.error({ error }, "could not write audit event"));
      return back(reply, ticket ? "device=" + ticket : "sso_error=busy", site);
    }

    // The provider's permanent ID wins. An email only links an invited account that isn't linked yet.
    let user = await app.users.findBySso(state.p, claims.sub);
    if (!user && claims.email) {
      const invited = await app.users.findByEmail(claims.email);
      if (invited && !invited.ssoSubject) {
        if(!invited.active || (invited.lockedUntil && +invited.lockedUntil>Date.now()))user=invited;
        else user=await app.users.linkSso(invited.id,claims.email,state.p,claims.sub);
      }
    }
    const who = user?.username ?? claims.email ?? `${state.p} account`;
    if (!user) {
      await audit(who, 401);
      return back(reply, "sso_error=not_invited");
    }
    if (!user.active) {
      await audit(who, 403);
      return back(reply, "sso_error=disabled");
    }
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      await audit(who, 423);
      return back(reply, "sso_error=locked");
    }
    await audit(who, 202);
    const ticket = app.jwt.sign({ sub: user.id, purpose: "mfa", version: credentialVersion(user) } satisfies MfaTicket, { expiresIn: "5m" });
    return back(reply, `sso=${ticket}`);
  });
}
