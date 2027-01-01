import { createServer } from "node:https";
import { createSecureContext, TLSSocket } from "node:tls";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { X509Certificate } from "node:crypto";
import { z } from "zod";

type Identity = { cert: Buffer; key: Buffer };

// The dedicated client CA validates the chain. The registry binds a specific
// leaf to one property. During rotation allow both old and new certificates.
export function deviceTrust(ca: Buffer, registry: unknown) {
  new X509Certificate(ca);
  const entries = z.array(z.object({
    site: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  }).strict()).min(1).parse(registry);
  const sites = new Map<string,string>();
  for (const entry of entries) {
    const fingerprint = entry.sha256.toLowerCase();
    if (sites.has(fingerprint)) throw Error("Duplicate appliance certificate");
    sites.set(fingerprint,entry.site);
  }
  function accepts(req: IncomingMessage, site: string) {
    const socket = req.socket;
    if (!(socket instanceof TLSSocket) || !socket.authorized) return false;
    const cert = socket.getPeerX509Certificate();
    // TLS keep-alive can outlive the certificate.
    return !!cert && !cert.ca && Date.parse(cert.validFrom) <= Date.now() && Date.now() < Date.parse(cert.validTo)
      && sites.get(cert.fingerprint256.replaceAll(":", "").toLowerCase()) === site;
  }
  return { ca, accepts };
}
export type DeviceTrust = ReturnType<typeof deviceTrust>;

export function loadDeviceTrust(env: NodeJS.ProcessEnv) {
  const dir = env.FLEET_REPORT_MTLS_DIR;
  if (!dir) return;
  if (!env.FLEET_REPORT_TLS_DIR) throw Error("Device authentication needs the fleet TLS listener");
  return deviceTrust(readFileSync(dir + "/client-ca.pem"), JSON.parse(readFileSync(dir + "/devices.json", "utf8")));
}
import type { FastifyInstance } from "fastify";
import { Agent } from "undici";

const hybrid = "X25519MLKEM768";
const strict = { minVersion: "TLSv1.3" as const, ecdhCurve: hybrid };

export function fleetAgent(mode: string, ca?: Buffer, identity?: Identity) {
  if (mode !== "require" && mode !== "prefer") throw Error("Invalid fleet TLS policy");
  const settings =
    mode === "require"
      ? strict
      : {
          minVersion: "TLSv1.2" as const,
          ecdhCurve: hybrid + ":X25519:P-256:P-384",
        };
  // Fail before making any request if this runtime lacks ML-KEM.
  createSecureContext({ ...strict, ...identity });
  return new Agent({ connect: { ...settings, rejectUnauthorized: true, ca, ...identity }, maxHeaderSize: 16384 });
}

// Optional second socket for appliance communication. No staff, login or dashboard routes.
export function reportListener(app: FastifyInstance, cert: Buffer, key: Buffer, trust?: DeviceTrust) {
  return createServer({ ...strict, cert, key,
    ...(trust && { ca: trust.ca, requestCert:true, rejectUnauthorized:true }),
    handshakeTimeout: 10000, requestTimeout: 30000 }, (req, res) => {
    if (
      req.method !== "POST" ||
      !/^\/api\/fleet\/report\/[a-z0-9][a-z0-9-]{1,62}(?:\/(?:claim|next|result|standards|update|copies|staff-device|console|console\/answer))?$/.test(req.url || "")
    ) {
      res.writeHead(404, { connection: "close" }).end();
      return;
    }
    app.routing(req, res);
  });
}
