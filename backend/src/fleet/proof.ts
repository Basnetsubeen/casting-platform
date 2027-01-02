import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AttemptLimiter } from "../attempt-limiter.js";
import { usedKey } from "../passkeys.js";

const QUIET = 30 * 60_000, QUESTION = 5 * 60_000;
const proofBody = z.union([z.object({ code: z.string().trim().regex(/^\d{6}$/) }), z.object({ passkey: usedKey })]);

/** What a person has shown about themselves for a root shell. `shell` is when they last proved who they are, or last typed. */
export type Proof = { asked?: { challenge: string; at: number }; shell?: number };

/** Before a root shell opens, a sign-in alone isn't enough: the person proves again that it is them. */
export function identityProof(app: FastifyInstance) {
  const guesses = new AttemptLimiter(5, 15 * 60_000);
  return {
    fresh: (p?: Proof) => !!p?.shell && Date.now() - p.shell <= QUIET,
    again: (reply: FastifyReply) => reply.preconditionRequired("Confirm that it's you again to use the command line."),
    /** This person's passkeys, and what to sign with one. The page picks those made on its own address: a browser doesn't send that address here. */
    question(req: FastifyRequest, p: Proof) {
      const me = req.account!, keys = app.provesKey ? me.passkeys.map(({ id, origin }) => ({ id, origin })) : [];
      if (keys.length) p.asked = { challenge: randomBytes(32).toString("base64url"), at: Date.now() };
      return { keys, only: me.passkeyOnly, ...(keys.length && { challenge: p.asked!.challenge }) };
    },
    async prove(req: FastifyRequest, reply: FastifyReply, p: Proof) {
      const me = req.account!, given = proofBody.safeParse(req.body);
      if (!given.success) return reply.badRequest("Enter the six digits from your authenticator app.");
      if (!app.provesCode) return reply.conflict("The hub has to ask for a code at sign-in first. Set FLEET_MFA_KEY on it.");
      if (guesses.blocked(me.id)) return reply.tooManyRequests("Too many wrong codes. Try again in 15 minutes.");
      if ("passkey" in given.data) {
        const q = p.asked;
        delete p.asked;
        if (!q || Date.now() - q.at > QUESTION || !await app.provesKey?.(me, given.data.passkey, q.challenge)) { guesses.fail(me.id); return reply.badRequest("That passkey didn't work. Try again."); }
      } else if (me.passkeyOnly) return reply.badRequest("This account uses a passkey. Choose “Use your passkey”.");
      else if (!await app.provesCode(me, given.data.code)) { guesses.fail(me.id); return reply.badRequest("That code didn't work. Wait for the next one and try again."); }
      p.shell = Date.now();
      return reply.code(204).send();
    },
  };
}
export type IdentityProof = ReturnType<typeof identityProof>;
