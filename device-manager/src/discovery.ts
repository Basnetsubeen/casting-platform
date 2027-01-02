import os from "node:os";
import mdns from "multicast-dns";

export interface DiscoveredCastDevice {
  name: string;
  model?: string;
  ip: string;
  castId?: string;
  port: number;
  /** Instance name on the network, e.g. Chromecast-abc123._googlecast._tcp.local */
  instance: string;
}

const SERVICE = "_googlecast._tcp.local";

/** Parses Cast TXT records: id=<uuid>, md=<model>, fn=<friendly name>. */
export function parseTxt(data: unknown): Record<string, string> {
  const entries = Array.isArray(data) ? data : [data];
  const out: Record<string, string> = {};
  for (const entry of entries) {
    const s = Buffer.isBuffer(entry) ? entry.toString("utf8") : String(entry ?? "");
    const eq = s.indexOf("=");
    if (eq > 0) out[s.slice(0, eq)] = s.slice(eq + 1);
  }
  return out;
}

/** Every IPv4 interface except loopback: the TV VLANs live on separate interfaces. */
function interfaceAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a): a is os.NetworkInterfaceInfo => Boolean(a) && a!.family === "IPv4" && !a!.internal)
    .map((a) => a.address);
}

/**
 * Sends a Google Cast mDNS query on every interface, again each second because Wi-Fi loses
 * multicast, and collects answers for `windowMs`.
 * Answers from one device arrive spread over PTR/SRV/TXT/A records, so they are merged by
 * instance name.
 */
export async function discoverCastDevices(windowMs = 3000): Promise<DiscoveredCastDevice[]> {
  const found = new Map<string, Partial<DiscoveredCastDevice> & { target?: string }>();
  const addresses = new Map<string, string>();
  // `interface` picks where queries go out and which group membership is joined; binding to the
  // interface's own address (multicast-dns's default when `interface` is set) would stop the
  // socket from receiving replies sent to the multicast group, so bind to the wildcard.
  const sockets = interfaceAddresses().map((addr) => mdns({ interface: addr, bind: "0.0.0.0", reuseAddr: true }));
  if (sockets.length === 0) sockets.push(mdns({ reuseAddr: true }));

  const onResponse = (response: mdns.ResponsePacket) => {
    for (const record of [...response.answers, ...response.additionals]) {
      if (record.type === "PTR" && record.name === SERVICE) {
        const instance = String(record.data);
        if (!found.has(instance)) found.set(instance, { instance });
      } else if (record.type === "SRV" && record.name.endsWith(SERVICE)) {
        const entry = found.get(record.name) ?? { instance: record.name };
        entry.port = record.data.port;
        entry.target = record.data.target;
        found.set(record.name, entry);
      } else if (record.type === "TXT" && record.name.endsWith(SERVICE)) {
        const txt = parseTxt(record.data);
        const entry = found.get(record.name) ?? { instance: record.name };
        if (txt.fn) entry.name = txt.fn;
        if (txt.md) entry.model = txt.md;
        if (txt.id) entry.castId = txt.id;
        found.set(record.name, entry);
      } else if (record.type === "A") {
        addresses.set(record.name, String(record.data));
      }
    }
  };

  for (const s of sockets) {
    s.on("response", onResponse);
    s.on("error", () => undefined);
  }
  const ask = () => sockets.forEach((s) => s.query({ questions: [{ name: SERVICE, type: "PTR" }] }));
  ask();
  const again = setInterval(ask, 1000);
  await new Promise((r) => setTimeout(r, windowMs));
  clearInterval(again);
  for (const s of sockets) s.destroy();

  return [...found.values()]
    .map((e) => ({
      instance: e.instance!,
      name: e.name ?? e.instance!.replace(`.${SERVICE}`, ""),
      model: e.model,
      castId: e.castId,
      port: e.port ?? 8009,
      ip: (e.target && addresses.get(e.target)) ?? "",
    }))
    .filter((d) => d.ip);
}
