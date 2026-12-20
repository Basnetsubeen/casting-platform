import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { isIP } from "node:net";
import { gunzipSync } from "node:zlib";
import ipaddr from "ipaddr.js";
import { bodyLimit } from "./guide.js";
import { XmltvError } from "./xmltv.js";

// A console-supplied URL is public, credential-free HTTPS. Private provider URLs
// can only be provisioned by the operator through the backend environment.
export function publicFeed(value: string) {
  try {
    const u = new URL(value);
    return /^https:\/\//i.test(value) && !/[?#\\\s]/.test(value) && !u.port && !u.username &&
      !u.password && u.hostname.includes(".") && !isIP(u.hostname) && !u.hostname.includes(":");
  } catch { return false; }
}

export function publicAddress(ip: string) {
  return ipaddr.isValid(ip) && ipaddr.process(ip).range() === "unicast" && isIP(ip) === 4;
}

export async function download(source: string) {
  const operator = source === "@site";
  const value = operator ? process.env.IPTV_XMLTV_URL : source;
  if (!value || (!operator && !publicFeed(value))) throw new XmltvError("Configure a valid HTTPS guide feed.");
  const u = new URL(value);
  if (u.protocol !== "https:" || u.username || u.password) throw new XmltvError("The site feed must use HTTPS.");
  const timeout = AbortSignal.timeout(12_000);
  // Pin the validated address, preserving the certificate hostname and Host
  // header. No redirects, second DNS lookup, ambient cookies or proxy credentials.
  let address = u.hostname.replace(/^\[|\]$/g, "");
  if (!operator) {
    const answers = await Promise.race([
      lookup(u.hostname, { all: true, family: 4 }),
      new Promise<never>((_, reject) => timeout.addEventListener("abort", () => reject(Error()), { once: true })),
    ]);
    if (!answers.length || answers.some(a => !publicAddress(a.address)))
      throw new XmltvError("Use a public provider or a provisioned site feed.");
    address = answers[0].address;
  }
  return new Promise<Buffer>((resolve, reject) => {
    const req = get({ hostname: address, port: u.port || 443, path: u.pathname + u.search,
      headers: { host: u.host, "accept-encoding": "gzip", accept: "application/xml, text/xml" },
      servername: isIP(address) ? undefined : u.hostname, agent: false, signal: timeout }, res => {
      res.on("error", reject);
      if (res.statusCode !== 200) {
        res.destroy();
        return reject(new XmltvError("Provider returned HTTP " + res.statusCode + ". Check the direct feed URL."));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        if ((size += chunk.length) > bodyLimit) {
          reject(new XmltvError("Guide exceeds 8 MB."));
          res.destroy();
        } else chunks.push(chunk);
      });
      res.on("end", () => {
        const file = Buffer.concat(chunks);
        try {
          resolve(file[0] === 31 && file[1] === 139 ? gunzipSync(file, { maxOutputLength: bodyLimit }) : file);
        } catch { reject(new XmltvError("Invalid gzip file or expanded guide exceeds 8 MB.")); }
      });
    });
    req.on("error", reject);
  });
}
