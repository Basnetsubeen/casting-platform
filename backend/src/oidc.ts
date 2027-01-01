import { createHash, createPublicKey, randomBytes, verify, type JsonWebKey } from "node:crypto";

// OpenID Connect sign-in with work directories: authorization code flow with PKCE.
// ID tokens are checked here with Node's crypto (RS256 only), so no extra library is needed.

export type ProviderId = "microsoft" | "google" | "jumpcloud" | "custom";
export type Provider = {
  id: ProviderId;
  label: string;
  discovery: string;
  clientId: string;
  clientSecret: string;
  /** Approved Workspace or work email domains. */
  domains?: string[];
  issuer?: string;
  // Explicit preapproved subjects for directories that omit email_verified.
  subjects?: Record<string,string>;
  invitations?: Map<string,string>;
};
type Env = Record<string, string | undefined>;
type Meta = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
export type Claims = { sub: string; email: string | null;
  /** The name a Microsoft account signs in with. Its owner can't change it, their company can, so it never links an account. */
  login?: string };
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const MULTI_TENANT = new Set(["common", "organizations", "consumers"]);

/** Pin an invited address to an identity maintained by the directory operator. */
function identityMap(raw?: string): Record<string,string> {
  const entries=JSON.parse(raw||"{}");
  if(!entries||typeof entries!=="object"||Array.isArray(entries))throw Error("Invalid OIDC identity mapping");
  const result:Record<string,string>=Object.create(null);
  const seen=new Set<string>();
  for(const [address,id] of Object.entries(entries)){
    const email=address.trim().toLowerCase();
    if(!/^[^@\s]+@[^@\s]+$/.test(email)||typeof id!=="string"||!id.trim()||result[email]||seen.has(id))
      throw Error("Invalid or duplicate OIDC identity mapping");
    result[email]=id;
    seen.add(id);
  }
  return result;
}

const regions = new Map([["us","oauth.id.jumpcloud.com"],["eu","oauth.id.eu.jumpcloud.com"],["in","oauth.id.in.jumpcloud.com"]]);
/** Only enable configured directories. */
export function providersFromEnv(env: Env): Provider[] {
  const out: Provider[] = [];
  const ms = { tenant: env.FLEET_OIDC_MICROSOFT_TENANT, id: env.FLEET_OIDC_MICROSOFT_CLIENT_ID, secret: env.FLEET_OIDC_MICROSOFT_CLIENT_SECRET };
  if (ms.tenant && ms.id && ms.secret) {
    if (MULTI_TENANT.has(ms.tenant.toLowerCase()) || !/^[a-z0-9-]+(?:[.][a-z0-9-]+)*$/i.test(ms.tenant)) {
      throw Error("Set FLEET_OIDC_MICROSOFT_TENANT to your own tenant ID or domain, not a shared endpoint.");
    }
    out.push({
      id: "microsoft",
      label: "Microsoft",
      invitations: new Map(Object.entries(identityMap(env.FLEET_OIDC_MICROSOFT_OBJECT_IDS)).map(([email,id])=>[id,email])),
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
  for(const id of ["jumpcloud","custom"] as const){
    const prefix="FLEET_OIDC_"+id.toUpperCase()+"_";
    const clientId=env[prefix+"CLIENT_ID"],clientSecret=env[prefix+"CLIENT_SECRET"];
    if(!clientId&&!clientSecret)continue;
    const host=regions.get((env.FLEET_OIDC_JUMPCLOUD_REGION||"us").toLowerCase());
    if(id==="jumpcloud"&&!host)throw Error("JumpCloud region must be US, EU or IN");
    const issuer=id==="jumpcloud"?"https://"+host+"/":env[prefix+"ISSUER"];
    const domains=(env[prefix+"DOMAINS"]??"").split(",").map(s=>s.trim().toLowerCase()).filter(Boolean);
    if(!clientId||!clientSecret||!issuer||!domains.length)throw Error("Incomplete "+id+" OIDC settings");
    const url=new URL(issuer);
    if(url.protocol!=="https:"||url.search||url.hash||url.username||url.password)
      throw Error("Invalid OIDC issuer");
    const subjects=identityMap(env[prefix+"SUBJECTS"]);
    out.push({id,label:id==="jumpcloud"?"JumpCloud":env[prefix+"LABEL"]?.trim().slice(0,60)||"Work account",
      issuer,discovery:issuer.replace(/\/$/,"")+"/.well-known/openid-configuration",clientId,clientSecret,domains,subjects});
  }
  return out;
}

/** The hub's public HTTPS origin, used for the callback. Plain http is accepted for localhost only. */
export function publicOrigin(raw: string | undefined): string {
  const url = raw ? new URL(raw) : null;
  const local = url?.hostname === "localhost" || url?.hostname === "127.0.0.1";
  if (!url || url.pathname !== "/" || url.hash || url.username || url.password || url.search || !(url.protocol === "https:" || (local && url.protocol === "http:"))) {
    throw Error("Set FLEET_PUBLIC_URL to the hub's HTTPS origin, without a path, for Fleet sign-in.");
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
    const res = await this.fetchFn(url, { ...init, redirect:"error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw Error(`${this.provider.label} returned HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  async metadata(now = Date.now()): Promise<Meta> {
    if (!this.meta || now - this.meta.at > OidcClient.TTL) {
      const m = await this.json<Meta>(this.provider.discovery);
      for (const k of ["issuer", "authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
        if (typeof m[k] !== "string" || (k !== "issuer" && !m[k].startsWith("https://"))) throw Error(`${this.provider.label} discovery is missing ${k}`);
      }
      if(this.provider.issuer){
        if(m.issuer!==this.provider.issuer)throw Error("Unexpected discovery issuer");
        for(const endpoint of [m.authorization_endpoint,m.token_endpoint,m.jwks_uri]){
          const url=new URL(endpoint);
          if(url.origin!==new URL(m.issuer).origin||url.username||url.password)throw Error("Unexpected OIDC endpoint");
        }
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
      ...((this.provider.id==="google"||this.provider.id==="microsoft")?{prompt:"select_account"}:{}),
    };
    if (this.provider.id==="google" && this.provider.domains?.length === 1) params.hd = this.provider.domains[0];
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.toString();
  }

  /** Swaps the code for an ID token and returns its checked claims. */
  async exchange(o: { code: string; verifier: string; redirectUri: string; nonce: string }, now = Date.now()): Promise<Claims & { token: string }> {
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
    return { ...await this.verifyIdToken(tokens.id_token, o.nonce, now), token: tokens.id_token };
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
    if (!audOk || (c.azp!==undefined && c.azp!==this.provider.clientId)) throw Error("Wrong ID token audience");
    if (typeof c.exp !== "number" || c.exp * 1000 < now - 60_000) throw Error("Expired ID token");
    if (typeof c.iat !== "number" || c.iat * 1000 > now + 5 * 60_000) throw Error("ID token from the future");
    if (c.nonce !== nonce) throw Error("Wrong ID token nonce");
    if (typeof c.sub !== "string" || !c.sub) throw Error("ID token has no subject");

    if (this.provider.id === "microsoft") {
      if(typeof c.tid!=="string" || !c.tid || issuer!=="https://login.microsoftonline.com/"+c.tid+"/v2.0")
        throw Error("Unexpected Microsoft tenant");
      // Existing links resolve by sub. For new invitations use only a pre-approved directory object ID.
      const email=typeof c.oid==="string"?this.provider.invitations?.get(c.oid):undefined;
      return {sub:c.sub,email:email??null,...(typeof c.preferred_username==="string"&&{login:c.preferred_username.trim().toLowerCase()})};
    }
    if (this.provider.id === "google") {
      if (typeof c.email!=="string" || c.email_verified !== true) throw Error("Google email is not verified");
      if (typeof c.hd !== "string" || !this.provider.domains!.includes(c.hd.toLowerCase())) throw Error("Not a permitted Google Workspace domain");
    }
    if(this.provider.id==="jumpcloud"||this.provider.id==="custom"){
      const email=typeof c.email==="string"?c.email.trim().toLowerCase():"";
      const parts=email.split("@");
      if(parts.length!==2||!parts[0]||!this.provider.domains?.includes(parts[1]))throw Error("Unapproved work email");
      const pinned=this.provider.subjects?.[email];
      if(pinned?pinned!==c.sub:c.email_verified!==true)throw Error("Unverified work email");
      // Changing a custom directory must not transfer the old issuer's subject IDs.
      const sub=createHash("sha256").update(JSON.stringify([issuer,c.sub])).digest("hex");
      return {sub,email};
    }
    return { sub: c.sub, email: typeof c.email==="string"?c.email.trim().toLowerCase():null };
  }
}
