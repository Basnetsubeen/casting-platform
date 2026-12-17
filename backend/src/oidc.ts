import { createHash, createPublicKey, randomBytes, verify, type JsonWebKey } from "node:crypto";

// OpenID Connect sign-in with Microsoft Entra ID or Google Workspace: authorization code flow with PKCE.
// ID tokens are checked here with Node's crypto (RS256 only), so no extra library is needed.

export type ProviderId = "microsoft" | "google";
export type Provider = {
  id: ProviderId;
  label: string;
  discovery: string;
  clientId: string;
  clientSecret: string;
  /** Google Workspace domains allowed through the `hd` claim. */
  domains?: string[];
};
type Env = Record<string, string | undefined>;
type Meta = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
export type Claims = { sub: string; email: string | null };
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const MULTI_TENANT = new Set(["common", "organizations", "consumers"]);

/** Configured providers. A provider with any setting missing is left out; a bad setting stops startup. */
export function providersFromEnv(env: Env): Provider[] {
  const out: Provider[] = [];
  const ms = { tenant: env.FLEET_OIDC_MICROSOFT_TENANT, id: env.FLEET_OIDC_MICROSOFT_CLIENT_ID, secret: env.FLEET_OIDC_MICROSOFT_CLIENT_SECRET };
  if (ms.tenant && ms.id && ms.secret) {
    if (MULTI_TENANT.has(ms.tenant.toLowerCase()) || !/^[\w.-]+$/.test(ms.tenant)) {
      throw Error("Set FLEET_OIDC_MICROSOFT_TENANT to your own tenant ID or domain, not a shared endpoint.");
    }
    out.push({
      id: "microsoft",
      label: "Microsoft",
      discovery: `https://login.microsoftonline.com/${ms.tenant}/v2.0/.well-known/openid-configuration`,
      clientId: ms.id,
      clientSecret: ms.secret,
    });
  }
  const g = { id: env.FLEET_OIDC_GOOGLE_CLIENT_ID, secret: env.FLEET_OIDC_GOOGLE_CLIENT_SECRET, domains: env.FLEET_OIDC_GOOGLE_DOMAINS };
  if (g.id && g.secret) {
    const domains = (g.domains ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
    if (!domains.length) throw Error("Set FLEET_OIDC_GOOGLE_DOMAINS to your Google Workspace domains.");
    out.push({ id: "google", label: "Google", discovery: "https://accounts.google.com/.well-known/openid-configuration", clientId: g.id, clientSecret: g.secret, domains });
  }
  return out;
}

/** The hub's public HTTPS origin, used for the callback. Plain http is accepted for localhost only. */
export function publicOrigin(raw: string | undefined): string {
  const url = raw ? new URL(raw) : null;
  const local = url?.hostname === "localhost" || url?.hostname === "127.0.0.1";
  if (!url || url.pathname !== "/" || url.search || !(url.protocol === "https:" || (local && url.protocol === "http:"))) {
    throw Error("Set FLEET_PUBLIC_URL to the hub's HTTPS origin, without a path, to use Microsoft or Google sign-in.");
  }
  return url.origin;
}

export const b64url = (buf: Buffer) => buf.toString("base64url");
export function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}

export class OidcClient {
  private meta?: { value: Meta; at: number };
  private jwks?: { keys: (JsonWebKey & { kid?: string })[]; at: number };
  private static readonly TTL = 60 * 60_000;

  constructor(readonly provider: Provider, private readonly fetchFn: FetchFn = fetch) {}

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchFn(url, { ...init, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw Error(`${this.provider.label} returned HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  async metadata(now = Date.now()): Promise<Meta> {
    if (!this.meta || now - this.meta.at > OidcClient.TTL) {
      const m = await this.json<Meta>(this.provider.discovery);
      for (const k of ["issuer", "authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
        if (typeof m[k] !== "string" || (k !== "issuer" && !m[k].startsWith("https://"))) throw Error(`${this.provider.label} discovery is missing ${k}`);
      }
      this.meta = { value: m, at: now };
    }
    return this.meta.value;
  }

  // Keys rotate: an unknown key ID refreshes the set, at most once every five minutes.
  private async key(kid: string, now: number) {
    const find = () => this.jwks?.keys.find((k) => k.kid === kid && k.kty === "RSA");
    if (!this.jwks || now - this.jwks.at > OidcClient.TTL || (!find() && now - this.jwks.at > 5 * 60_000)) {
      const set = await this.json<{ keys: (JsonWebKey & { kid?: string })[] }>((await this.metadata(now)).jwks_uri);
      this.jwks = { keys: Array.isArray(set.keys) ? set.keys : [], at: now };
    }
    return find();
  }

  async authorizeUrl(o: { redirectUri: string; state: string; nonce: string; challenge: string }) {
    const url = new URL((await this.metadata()).authorization_endpoint);
    const params: Record<string, string> = {
      client_id: this.provider.clientId,
      response_type: "code",
      redirect_uri: o.redirectUri,
      scope: "openid email profile",
      state: o.state,
      nonce: o.nonce,
      code_challenge: o.challenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    };
    if (this.provider.domains?.length === 1) params.hd = this.provider.domains[0];
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.toString();
  }

  /** Swaps the code for an ID token and returns its checked claims. */
  async exchange(o: { code: string; verifier: string; redirectUri: string; nonce: string }, now = Date.now()): Promise<Claims> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: o.code,
      redirect_uri: o.redirectUri,
      client_id: this.provider.clientId,
      client_secret: this.provider.clientSecret,
      code_verifier: o.verifier,
    });
    const tokens = await this.json<{ id_token?: unknown }>((await this.metadata(now)).token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body,
    });
    if (typeof tokens.id_token !== "string") throw Error(`${this.provider.label} returned no ID token`);
    return this.verifyIdToken(tokens.id_token, o.nonce, now);
  }

  async verifyIdToken(token: string, nonce: string, now = Date.now()): Promise<Claims> {
    const parts = token.split(".");
    if (parts.length !== 3) throw Error("Malformed ID token");
    const [h, p, s] = parts;
    const header = JSON.parse(Buffer.from(h, "base64url").toString()) as { alg?: unknown; kid?: unknown };
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw Error("Unsupported ID token signature");
    const jwk = await this.key(header.kid, now);
    if (!jwk) throw Error("Unknown ID token key");
    const ok = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
    if (!ok) throw Error("Bad ID token signature");

    const c = JSON.parse(Buffer.from(p, "base64url").toString()) as Record<string, unknown>;
    const { issuer } = await this.metadata(now);
    const aud = c.aud;
    const audOk = aud === this.provider.clientId || (Array.isArray(aud) && aud.includes(this.provider.clientId) && (aud.length === 1 || c.azp === this.provider.clientId));
    if (c.iss !== issuer) throw Error("Wrong ID token issuer");
    if (!audOk) throw Error("Wrong ID token audience");
    if (typeof c.exp !== "number" || c.exp * 1000 < now - 60_000) throw Error("Expired ID token");
    if (typeof c.iat !== "number" || c.iat * 1000 > now + 5 * 60_000) throw Error("ID token from the future");
    if (c.nonce !== nonce) throw Error("Wrong ID token nonce");
    if (typeof c.sub !== "string" || !c.sub) throw Error("ID token has no subject");

    if (this.provider.id === "google") {
      if (c.email_verified !== true) throw Error("Google email is not verified");
      if (typeof c.hd !== "string" || !this.provider.domains!.includes(c.hd.toLowerCase())) throw Error("Not a permitted Google Workspace domain");
    }
    const email = [c.email, c.preferred_username].find((v): v is string => typeof v === "string" && v.includes("@"));
    return { sub: c.sub, email: email?.trim().toLowerCase() ?? null };
  }
}
