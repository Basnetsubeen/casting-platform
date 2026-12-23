import dgram from "node:dgram";
import { httpJson, httpText, tcpOpen } from "./net.js";
import type { Device } from "./types.js";

/** What a device says about itself. Nothing here is proof of identity: any device can claim it. */
export type Identity = Partial<Pick<Device, "kind" | "platform" | "brand" | "model" | "firmware" | "serial" | "mac" | "castBuiltIn">>;
export interface Description { manufacturer?: string; model?: string; serial?: string }

export interface Probes {
  json(url: string): Promise<{ status: number; body: unknown } | null>;
  port(port: number): Promise<boolean>;
  upnp(): Promise<Description | null>;
}

const clean = (value: unknown): string | undefined =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f<>]+/g, " ").trim().slice(0, 80) || undefined : undefined;

export function parseDescription(xml: string): Description | null {
  const tag = (name: string) => clean(new RegExp(`<${name}>([^<]{0,200})`, "i").exec(xml)?.[1]);
  const manufacturer = tag("manufacturer");
  const model = tag("modelNumber") ?? tag("modelName");
  return manufacturer || model ? { manufacturer, model, serial: tag("serialNumber") } : null;
}

/** Asks one device for its UPnP description. The address it gives must be its own. */
export async function upnpDescription(ip: string, { port = 1900, waitMs = 1500 } = {}): Promise<Description | null> {
  const urls = new Set<string>();
  await new Promise<void>((resolve) => {
    const socket = dgram.createSocket("udp4");
    const stop = () => { clearTimeout(timer); socket.close(); resolve(); };
    const timer = setTimeout(stop, waitMs);
    socket.on("error", stop);
    socket.on("message", (data, from) => {
      if (from.address !== ip || urls.size >= 4) return;
      const text = /^location:\s*(\S{1,300})/im.exec(data.toString("utf8"))?.[1];
      if (text && URL.canParse(text)) {
        const url = new URL(text);
        if (url.protocol === "http:" && url.hostname === ip) urls.add(url.href);
      }
    });
    socket.send(`M-SEARCH * HTTP/1.1\r\nHOST: ${ip}:${port}\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ssdp:all\r\n\r\n`, port, ip);
  });
  for (const url of urls) {
    const res = await httpText(url);
    const found = res?.status === 200 ? parseDescription(res.text) : null;
    if (found) return found;
  }
  return null;
}

type Json = Record<string, any>;

/**
 * Reads brand, model, firmware and serial without pairing. Android debugging is only checked for an
 * open port: connecting would put a prompt on the screen of a TV nobody has registered.
 */
export async function identify(
  ip: string,
  probes: Probes = { json: (url) => httpJson(url), port: (port) => tcpOpen(ip, port), upnp: () => upnpDescription(ip) },
): Promise<Identity> {
  const read = async (path: string): Promise<Json | null> => {
    const res = await probes.json(`http://${ip}${path}`);
    return res?.status === 200 && res.body && typeof res.body === "object" ? (res.body as Json) : null;
  };
  const [cast, samsung, philips, upnp, castPort, adbPort] = await Promise.all([
    read(":8008/setup/eureka_info?params=name,build_info,device_info"),
    read(":8001/api/v2/"),
    read(":1925/system"),
    probes.upnp(),
    probes.port(8009),
    probes.port(5555),
  ]);
  const maker = clean(cast?.device_info?.manufacturer) ?? upnp?.manufacturer;
  const details: Identity = {
    brand: maker,
    model: clean(cast?.device_info?.model_name) ?? upnp?.model,
    firmware: clean(cast?.build_info?.cast_build_revision),
    serial: upnp?.serial,
    mac: clean(cast?.device_info?.mac_address),
    castBuiltIn: castPort || undefined,
  };
  let found: Identity;
  if (samsung?.device && /samsung/i.test(String(samsung.device.type)))
    found = { ...details, platform: "samsung-tizen", brand: "Samsung", model: clean(samsung.device.modelName) ?? details.model, firmware: clean(samsung.device.firmwareVersion) ?? details.firmware, mac: clean(samsung.device.wifiMac) ?? details.mac };
  else if (adbPort) found = { ...details, platform: "android-tv" };
  else if (philips && clean(philips.model))
    found = { ...details, platform: "philips", brand: "Philips", model: clean(philips.model), firmware: clean(philips.softwareversion), serial: clean(philips.serialnumber) ?? details.serial };
  else if (/^LG\b/i.test(maker ?? "")) found = { ...details, platform: "lg-webos", brand: "LG" };
  else if (/samsung/i.test(maker ?? "")) found = { ...details, platform: "samsung-tizen", brand: "Samsung" };
  else if (/philips|tp vision/i.test(maker ?? "")) found = { ...details, platform: "philips", brand: "Philips" };
  else if (castPort) found = /^chromecast/i.test(details.model ?? "") ? { ...details, platform: "chromecast", brand: "Google" } : { ...details, platform: "android-tv" };
  else found = details;
  if (found.platform) found.kind = /^(chromecast|google tv streamer)/i.test(found.model ?? "") ? "cast-dongle" : "tv";
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined)) as Identity;
}
