import { lookup } from "node:dns/promises";
import { z } from "zod";
import type { CommandRunner } from "./apply.js";
import { host } from "./plan.js";

const unicast = (address: string) => {
  const first = Number(address.split(".")[0]);
  return first > 0 && first < 224;
};
export const reachSchema = z.object({ target: z.union([z.ipv4().refine(unicast), host]) }).strict();

export class ReachError extends Error {}
const HOPS = 20;

/** Exit code 1 means no reply, which is a result. Anything else means the test itself failed. */
async function ping(runner: CommandRunner, args: string[]): Promise<string> {
  try {
    return (await runner.run("ping", ["-n", "-W", "1", ...args])).stdout;
  } catch (error) {
    const { code, stdout = "", stderr = "" } = error as { code?: unknown; stdout?: string; stderr?: string };
    if (code === 1) return stdout;
    if (/unreachable/i.test(stderr)) throw new ReachError("The gateway has no route to this address.");
    throw error;
  }
}

export async function reach(runner: CommandRunner, target: string) {
  const address = z.ipv4().safeParse(target).success
    ? target
    : await lookup(target, 4).then(
        (found) => found.address,
        () => {
          throw new ReachError("The gateway could not look up this name. Check the name and the DNS servers.");
        },
      );
  if (!unicast(address)) throw new ReachError("This name does not point to a usable address.");
  const [replies, ...steps] = await Promise.all([
    ping(runner, ["-c", "4", "-i", "0.2", address]),
    // Each packet may travel one hop further than the last. The router that drops it names itself.
    ...Array.from({ length: HOPS }, (_, i) => ping(runner, ["-c", "1", "-t", String(i + 1), address])),
  ]);
  const hops = steps.map((out) =>
    / bytes from /.test(out) ? address : (/^From ([\d.]+):? .*Time to live exceeded/m.exec(out)?.[1] ?? null),
  );
  let end = hops.indexOf(address) + 1 || HOPS;
  while (end && !hops[end - 1]) end--;
  return {
    address,
    sent: 4,
    received: Number(/(\d+) received/.exec(replies)?.[1] ?? 0),
    averageMs: Number(/= [\d.]+\/([\d.]+)\//.exec(replies)?.[1] ?? NaN) || null,
    hops: hops.slice(0, end),
  };
}
