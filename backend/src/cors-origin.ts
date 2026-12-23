import type { FastifyRequest } from "fastify";

/** Pages served by this same machine on another port, plus CORS_ORIGINS. Other websites can't read the API. */
export function allowedOrigin(req: FastifyRequest, extra = process.env.CORS_ORIGINS ?? ""): boolean {
  const { origin, host } = req.headers;
  if (!origin || !host) return false;
  if (extra.split(",").some((o) => o.trim().replace(/\/$/, "") === origin)) return true;
  try {
    return new URL(origin).hostname === new URL("http://" + host).hostname;
  } catch {
    return false;
  }
}
