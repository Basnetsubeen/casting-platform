import { lookup as resolve, type LookupAddress } from "node:dns";
import { request, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";

const closed = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) closed.addSubnet(net, bits, "ipv4");
// Inside the public IPv6 range, but able to carry a private IPv4 address or never routed.
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) closed.addSubnet(net, bits, "ipv6");
const open6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");

export function isPublic(address: string) {
  const family = isIP(address);
  return family === 4 ? !closed.check(address, "ipv4") : family === 6 && open6.check(address, "ipv6") && !closed.check(address, "ipv6");
}

/** The other side answered, but not with a yes. */
export class Answered extends Error { constructor(readonly status: number) { super(`The other side answered ${status}.`); } }

const PRIVATE = "That address is inside a private network.";
/** The connection uses exactly the addresses checked here, so a name can't change its answer in between. */
const lookup: NonNullable<RequestOptions["lookup"]> = (host, options, done) =>
  resolve(host, { ...options, all: true }, (error, list: LookupAddress[]) => {
    if (error || !list.length) return done(error ?? new Error("not found"), "", 4);
    if (!list.every((a) => isPublic(a.address))) return done(new Error(PRIVATE), "", 4);
    return options.all ? done(null, list) : done(null, list[0].address, list[0].family);
  });

/** Sends JSON to a web address staff typed in. Only https, only the public internet, and it never follows a redirect. */
export function publicPost(address: string, body: unknown, over: RequestOptions = {}) {
  const url = new URL(address), host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:") return Promise.reject(new Error("Use an address that starts with https://."));
  if (isIP(host) && !isPublic(host)) return Promise.reject(new Error(PRIVATE));
  const text = Buffer.from(JSON.stringify(body));
  return new Promise<void>((ok, fail) => {
    const req = request(url, { method: "POST", lookup, agent: false, signal: AbortSignal.timeout(10_000), ...over, headers: { "content-type": "application/json", "content-length": text.length, ...(over.headers as object) } }, (res) => {
      const code = res.statusCode ?? 0;
      res.destroy();
      if (code >= 200 && code < 300) ok(); else fail(new Answered(code));
    });
    req.on("error", (e: NodeJS.ErrnoException) => fail(e.message === PRIVATE || e instanceof Answered ? e : new Error(e.name === "TimeoutError" || e.name === "AbortError" ? "It didn’t answer within 10 seconds." : "Couldn’t connect to it.")));
    req.end(text);
  });
}
