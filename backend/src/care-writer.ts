import type { PrismaClient } from "@prisma/client";
import type { Past } from "./review.js";

/** Each care module has a separate queue. A failed write must not stall the next incident. */
export function careWriter<T extends { past: Past[] }>(db: PrismaClient, id: string) {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    async save(state: T) {
      const payload = JSON.parse(JSON.stringify({ ...state, past: state.past.slice(0, 50) }));
      await db.siteConfig.upsert({ where: { id }, create: { id, payload }, update: { payload } });
    },
    serial<R>(work: () => Promise<R>): Promise<R> {
      const run = queue.then(work);
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
