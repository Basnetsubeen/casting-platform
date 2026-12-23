import { Resolver } from "node:dns/promises";
import net from "node:net";

/** Two unrelated providers, so one of them having trouble doesn't look like the hotel's fault. */
export const TARGETS = ["1.1.1.1", "8.8.8.8"];
export const NAME = "example.com";

/** Opens and closes a connection. Nothing about the hotel is sent. Returns milliseconds, or null. */
export function connect(address: string, port = 443, timeout = 3000): Promise<number | null> {
  return new Promise((done) => {
    const start = performance.now();
    const socket = net.connect({ host: address, port });
    const end = (ms: number | null) => { socket.destroy(); done(ms); };
    socket.setTimeout(timeout, () => end(null));
    socket.once("connect", () => end(Math.round(performance.now() - start)));
    socket.once("error", () => end(null));
  });
}

/** The appliance's own resolver settings, without the cache a system lookup may use. */
export async function resolve(name: string): Promise<boolean> {
  const resolver = new Resolver({ timeout: 2000, tries: 2 });
  return resolver.resolve4(name).then((found) => found.length > 0, () => false);
}
