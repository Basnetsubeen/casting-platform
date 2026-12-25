import { createServer } from "node:https";
import { createSecureContext } from "node:tls";
import type { FastifyInstance } from "fastify";
import { Agent } from "undici";

const hybrid = "X25519MLKEM768";
const strict = { minVersion: "TLSv1.3" as const, ecdhCurve: hybrid };

export function fleetAgent(mode: string, ca?: Buffer) {
  if (mode !== "require" && mode !== "prefer") throw Error("Invalid fleet TLS policy");
  const settings =
    mode === "require"
      ? strict
      : {
          minVersion: "TLSv1.2" as const,
          ecdhCurve: hybrid + ":X25519:P-256:P-384",
        };
  // Fail before making any request if this runtime lacks ML-KEM.
  createSecureContext(strict);
  return new Agent({ connect: { ...settings, rejectUnauthorized: true, ca }, maxHeaderSize: 16384 });
}

// Optional second socket for appliance communication. No staff, login or dashboard routes.
export function reportListener(app: FastifyInstance, cert: Buffer, key: Buffer) {
  return createServer({ ...strict, cert, key, handshakeTimeout: 10000, requestTimeout: 30000 }, (req, res) => {
    if (
      req.method !== "POST" ||
      !/^\/api\/fleet\/report\/[a-z0-9][a-z0-9-]{1,62}(?:\/(?:next|result|standards|console|console\/answer))?$/.test(req.url || "")
    ) {
      res.writeHead(404, { connection: "close" }).end();
      return;
    }
    app.routing(req, res);
  });
}
