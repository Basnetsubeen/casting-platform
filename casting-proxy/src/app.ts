import { setTimeout as delay } from "node:timers/promises";
import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { isIP, isIPv4 } from "node:net";

type Proof = { ip: string; session: string; device: string; authorization: string };
type Mapping = { roomNumber: string; chromecastIp: string };
function validRoom(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 128;
}

// A second pooled fetch can reuse another socket from the failed path.
// Use a fresh connection for each recovery attempt. Node's get never follows redirects.
function freshLookup(url: URL, headers: Record<string,string>, signal: AbortSignal): Promise<Response> {
  const get = url.protocol === "https:" ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    get(url, { headers, signal, agent: false }, (reply) => {
      const status = reply.statusCode ?? 503;
      if (status !== 200) {
        reply.resume();
        resolve(new Response(null, { status: status >= 400 ? status : 503 }));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      reply.on("error", reject);
      reply.on("data", (part: Buffer) => {
        size += part.length;
        if (size > 16384) reply.destroy(new Error("Invalid authorization response"));
        else chunks.push(part);
      });
      reply.on("end", () => resolve(new Response(Buffer.concat(chunks).toString("utf8"))));
    }).on("error", reject);
  });
}

export function createProxy(options: {
  backendUrl: string;
  sharedSecret: string;
  isolatedRoom?: string;
  request?: typeof fetch;
}) {
  const app = Fastify({ logger: { level: "warn" } });
  // Same rule as the API (backend/src/cors-origin.ts): only pages served by this machine, on any port.
  app.register(cors, () => (req: FastifyRequest, done: (error: Error | null, options: { origin: boolean }) => void) => {
    const { origin, host } = req.headers;
    const name = (url: string) => URL.canParse(url) ? new URL(url).hostname : null;
    const known = (process.env.CORS_ORIGINS ?? "").split(",").some((o) => o.trim().replace(/\/$/, "") === origin);
    done(null, { origin: !!origin && (known || (name(origin) !== null && name(origin) === name("http://" + host))) });
  });
  app.get("/", async () => ({ service: "casting-proxy", health: "/health" }));
  app.get("/health", async () => ({ ok: true }));

  // Registration is a readiness check. Only the database owns the mapping.
  app.post<{ Body: Mapping & { guestSessionId: string } }>("/api/proxy/register", async (req, reply) => {
    if (!options.sharedSecret || req.headers["x-proxy-secret"] !== options.sharedSecret)
      return reply.code(401).send({ error: "Unauthorized proxy registration" });
    const b = req.body;
    if (!validRoom(b?.roomNumber) || typeof b.guestSessionId !== "string" ||
        !/^[\w-]{16}$/.test(b.guestSessionId) || typeof b.chromecastIp !== "string" || !isIP(b.chromecastIp))
      return reply.code(400).send({ error: "Invalid registration" });
    return { ok: true };
  });

  async function resolve(proof: Proof, retried=false) {
    const url = new URL("/api/sessions/" + proof.session + "/authorize-proxy", options.backendUrl);
    url.searchParams.set("guestDeviceId", proof.device);
    if(retried) url.searchParams.set("retry","1");
    const deadline = AbortSignal.timeout(4200);
    const headers = { Authorization: proof.authorization,
      "x-proxy-secret": options.sharedSecret, "x-cast-client-ip": proof.ip };
    const request = (signal: AbortSignal, fresh: boolean) => fresh && !options.request
      ? freshLookup(url, headers, signal)
      : (options.request ?? fetch)(url, { headers, redirect: "error", signal });
    // A path change can strand both a pooled socket and the first new SYN.
    // Bound the entire read (including the body) below the 5 s discovery
    // budget. Allow a final socket if the route was still switching.
    const lookup = async (signal: AbortSignal, fresh: boolean) => {
      const res = await request(signal, fresh);
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        if ([400, 401, 403, 404, 410].includes(res.status)) return null;
        throw Error("Authorization service unavailable");
      }
      return await res.json() as Mapping & { authorized: boolean; expiresAt: string };
    };
    let result;
    for (let attempt = 0; ; attempt++) {
      const signal = retried || attempt === 2 ? deadline :
        AbortSignal.any([deadline, AbortSignal.timeout(attempt ? 1400 : 850)]);
      try {
        result = await lookup(signal, retried || attempt > 0);
        break;
      } catch (error) {
        const failure = error as { code?: string; cause?: { code?: string } };
        // fetch wraps socket errors in cause, while http.get returns the error directly.
        const code = failure?.cause?.code ?? failure?.code ?? "";
        const timeout = signal.aborted || (error instanceof Error && error.name === "TimeoutError");
        const pathDown = ["ENETDOWN", "ENETUNREACH", "EHOSTUNREACH", "EHOSTDOWN", "EADDRNOTAVAIL", "ETIMEDOUT"].includes(code);
        const reset = attempt === 0 && ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"].includes(code);
        if (retried || deadline.aborted || attempt === 2 || !(timeout || pathDown || reset)) throw error;
        if (pathDown) await delay((attempt ? 650 : 280) + Math.random() * 100, undefined, { signal: deadline });
        url.searchParams.set("retry", "1");
      }
    }
    if (!result) return null;
    if (result?.authorized !== true || !validRoom(result.roomNumber) ||
        typeof result.chromecastIp !== "string" || !isIP(result.chromecastIp) ||
        !Number.isFinite(Date.parse(result.expiresAt))) throw Error("Incomplete authorization");
    if (Date.parse(result.expiresAt) <= Date.now()) return null;
    return { roomNumber: result.roomNumber, chromecastIp: result.chromecastIp };
  }

  // Optional demo responder on a physically isolated, single-room segment only.
  // Keep one proof, never a cached authorization. A multicast question carries no guest identity.
  let last: Proof | undefined;
  let forget: ReturnType<typeof setTimeout> | undefined;
  app.addHook("onClose", async () => { clearTimeout(forget); last = undefined; });
  app.get<{ Params: { guestSessionId: string } }>("/api/proxy/discovery/:guestSessionId", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const session = req.params.guestSessionId;
    const device = req.headers["x-guest-device-id"];
    const authorization = req.headers.authorization;
    if (!/^[\w-]{16}$/.test(session) || typeof device !== "string" || device.length < 4 ||
        device.length > 256 || !authorization?.startsWith("Bearer "))
      return reply.code(401).send({ error: "Missing or invalid credentials" });
    try {
      const proof = { ip: req.ip, session, device, authorization };
      const mapping = await resolve(proof,(req.query as {retry?:string}).retry==="1");
      if (!mapping) return reply.code(401).send({ error: "Pairing expired or no longer active" });
      if (options.isolatedRoom === mapping.roomNumber) {
        last = proof;
        clearTimeout(forget);
        forget = setTimeout(() => { last = undefined; }, 120_000);
        forget.unref();
      }
      return mapping;
    } catch {
      return reply.code(503).send({ error: "Discovery temporarily unavailable" });
    }
  });

  let busy = false;
  async function address(name: string) {
    if (!last || busy || !options.isolatedRoom || name !== "chromecast-" + options.isolatedRoom + ".local") return;
    const proof = last;
    busy = true;
    try {
      const mapping = await resolve(proof);
      if (last !== proof) return;
      if (!mapping || mapping.roomNumber !== options.isolatedRoom) { last = undefined; return; }
      if (isIPv4(mapping.chromecastIp)) return mapping.chromecastIp;
    } catch { /* no answer when the backend cannot verify the stay */ }
    finally { busy = false; }
  }
  return { app, address };
}
