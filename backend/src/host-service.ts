import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Agent, fetch } from "undici";

export type HostTarget = { socketPath: string; url?: string };
export type HostAnswer = { status: number; body: unknown };

/** A host service on its root-only socket. It validates what it receives, and its answers and refusals pass through. */
export function hostService(app: FastifyInstance, target: HostTarget, down: string) {
  const agent = target.url ? undefined : new Agent({ connect: { socketPath: target.socketPath } });
  app.addHook("onClose", async () => { await agent?.close(); });
  return {
    call: async (path: string, method = "GET", body?: unknown): Promise<HostAnswer> => {
      const res = await fetch((target.url?.replace(/\/$/, "") || "http://localhost") + path, {
        method, dispatcher: agent, signal: AbortSignal.timeout(15_000),
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      return { status: res.status, body: await res.json() };
    },
    answer: async (req: FastifyRequest, reply: FastifyReply, work: () => Promise<HostAnswer>) => {
      try {
        const { status, body } = await work();
        return reply.header("Cache-Control", "no-store").code(status).send(body);
      } catch (error) {
        req.log.error({ error }, down);
        return reply.badGateway(down);
      }
    },
  };
}
