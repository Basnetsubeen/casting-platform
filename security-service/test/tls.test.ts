import { createPrivateKey, X509Certificate } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { afterEach, describe, expect, test } from "vitest";
import { deviceOf, gatewayOf, innerSource, isPublic } from "../src/address.js";
import { matcher } from "../src/tls/groups.js";
import { readHello } from "../src/tls/hello.js";
import { startProxy, type TlsReport } from "../src/tls/proxy.js";
import { issue, makeAuthority } from "../src/tls/x509.js";

const now = Date.now();
const hotel = makeAuthority("Hotel inspection", now), internet = makeAuthority("Public CA", now), unknown = makeAuthority("Unknown CA", now);
const open: { close(): unknown }[] = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); });

const site = (host: string, ca = internet, over: tls.TlsOptions = {}, answer = (s: tls.TLSSocket) => { s.on("data", (d) => s.end(`${s.servername} got ${d.length}`)); }) =>
  new Promise<number>((resolve) => {
    const leaf = issue(host, ca, now);
    const server = tls.createServer({ key: leaf.key, cert: leaf.cert, ...over }, (s) => { s.on("error", () => undefined); answer(s); });
    server.on("tlsClientError", () => undefined);
    open.push(server);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
  });
async function gateway(to: number, over: Partial<Parameters<typeof startProxy>[0]> = {}) {
  const reports: TlsReport[] = [], plain: Buffer[] = [];
  const outer = net.createServer({ allowHalfOpen: true, pauseOnConnect: true });
  await new Promise<void>((r) => outer.listen(0, "127.0.0.1", r));
  const proxy = await startProxy({
    server: outer, authority: hotel, bypass: () => null, badCertificates: "block", roots: [internet.cert], report: (r) => reports.push(r),
    dial: () => net.connect({ port: to, host: "127.0.0.1", allowHalfOpen: true }), target: () => ({ address: "198.51.100.9", port: 443 }),
    inner: { host: "127.0.0.1", port: 0, source: () => "127.0.0.1", tap: (d) => plain.push(d) }, ...over,
  });
  open.push(proxy);
  return { port: (outer.address() as net.AddressInfo).port, reports, stop: proxy.stop, plain: () => Buffer.concat(plain).toString("latin1") };
}
const visit = (port: number, host: string, over: tls.ConnectionOptions = {}, say = "GET /secret") => new Promise<{ body: string; issuer: string; alpn: unknown }>((resolve, reject) => {
  let body = "";
  const c = tls.connect({ port, host: "127.0.0.1", servername: host, ca: [hotel.cert, internet.cert], ...over }, () => c.write(say));
  c.on("data", (d) => (body += d)); c.on("error", reject); c.setTimeout(4000, () => c.destroy(Error("timed out")));
  let issuer = "", alpn: unknown;
  c.on("secureConnect", () => { issuer = String(c.getPeerCertificate().issuer.CN); alpn = c.alpnProtocol; });
  c.on("close", () => resolve({ body, issuer, alpn }));
});

describe("certificates", () => {
  test("a site certificate is signed by the hotel's own authority, names only that site and is short-lived", () => {
    const ca = new X509Certificate(hotel.cert), leaf = new X509Certificate(issue("www.example.com", hotel, now).cert.split(/(?<=END CERTIFICATE-----\n)/)[0]);
    expect(leaf.verify(ca.publicKey)).toBe(true);
    expect(leaf.checkIssued(ca)).toBe(true);
    expect([ca.ca, leaf.ca]).toEqual([true, false]);
    expect(leaf.checkHost("www.example.com")).toBe("www.example.com");
    expect(leaf.checkHost("example.com")).toBeUndefined();
    expect(Date.parse(leaf.validTo) - now).toBeLessThan(31 * 86_400_000);
    expect(leaf.serialNumber).not.toBe(new X509Certificate(issue("www.example.com", hotel, now).cert).serialNumber);
  });
  test("a leaf never carries the authority's key", () => {
    expect(createPrivateKey(issue("a.example", hotel, now).key).equals(createPrivateKey(hotel.key))).toBe(false);
  });
});

describe("the first message of a connection", () => {
  const hello = (over: tls.ConnectionOptions = {}) => new Promise<Buffer>((resolve) => {
    const s = net.createServer((c) => c.once("data", (d) => { resolve(d); c.destroy(); s.close(); }));
    s.listen(0, () => tls.connect({ port: (s.address() as net.AddressInfo).port, servername: "www.example.com", ...over }).on("error", () => undefined));
  });
  test("shows the site and what the client speaks", async () => {
    const data = await hello({ ALPNProtocols: ["h2", "http/1.1"] });
    expect(readHello(data)).toEqual({ host: "www.example.com", alpn: ["h2", "http/1.1"] });
    for (const cut of [0, 1, 4, 5, 40, data.length - 1]) expect(readHello(data.subarray(0, cut)), String(cut)).toBe("more");
  });
  test("is read even when split over several records", async () => {
    const body = (await hello()).subarray(5), parts: Buffer[] = [];
    for (let i = 0; i < body.length; i += 50) { const p = body.subarray(i, i + 50); parts.push(Buffer.from([22, 3, 1, 0, p.length]), p); }
    expect(readHello(Buffer.concat(parts))).toMatchObject({ host: "www.example.com" });
  });
  test("anything else is not TLS, and damaged messages never throw", async () => {
    expect(readHello(Buffer.from("GET / HTTP/1.1\r\n"))).toBe("other");
    const data = await hello();
    for (let i = 0; i < 400; i++) { const bad = Buffer.from(data); bad[5 + ((i * 7919) % (data.length - 5))] ^= 1 + (i % 255); expect(() => readHello(bad)).not.toThrow(); }
  });
  test("a name that isn't a website name is treated as hidden", async () => {
    const data = await hello(); const at = data.indexOf("www.example.com");
    data.write("www/../ple\n.com", at, "latin1");
    expect(readHello(data)).toMatchObject({ host: null });
  });
});

describe("inspection", () => {
  test("the engine reads the traffic, the device and the site still use encryption", async () => {
    const g = await gateway(await site("shop.example"));
    expect(await visit(g.port, "shop.example")).toMatchObject({ body: "shop.example got 11", issuer: "Hotel inspection" });
    expect(g.plain()).toContain("GET /secret");
    expect(g.plain()).toContain("shop.example got 11");
    expect(g.reports).toMatchObject([{ action: "inspected", host: "shop.example", client: "127.0.0.1" }]);
  });
  test("web traffic is asked for in the form the engine reads best", async () => {
    const g = await gateway(await site("shop.example", internet, { ALPNProtocols: ["h2", "http/1.1"] }));
    expect(await visit(g.port, "shop.example", { ALPNProtocols: ["h2", "http/1.1"] })).toMatchObject({ alpn: "http/1.1" });
    expect(await visit(g.port, "shop.example", { ALPNProtocols: ["h2"] })).toMatchObject({ alpn: "h2" });
  });
  test("a private site is passed on untouched: the device sees the site's own certificate", async () => {
    const g = await gateway(await site("bank.example"), { bypass: (host) => (host === "bank.example" ? "finance" : null) });
    expect(await visit(g.port, "bank.example")).toMatchObject({ body: "bank.example got 11", issuer: "Public CA" });
    expect(g.plain()).not.toContain("GET /secret");
    expect(g.reports).toMatchObject([{ action: "bypassed", reason: "finance", host: "bank.example" }]);
  });
  test("a site with a false certificate is never vouched for", async () => {
    for (const [ca, host] of [[unknown, "shop.example"], [internet, "other.example"]] as const) {
      const g = await gateway(await site(host, ca));
      await expect(visit(g.port, "shop.example")).rejects.toThrow();
      expect(g.plain()).toBe("");
      expect(g.reports).toMatchObject([{ action: "bad_certificate" }]);
    }
  });
  test("or is passed on untouched, so the browser shows its own warning, when the hotel prefers that", async () => {
    const g = await gateway(await site("shop.example", unknown), { badCertificates: "pass" });
    expect(await visit(g.port, "shop.example", { rejectUnauthorized: false })).toMatchObject({ issuer: "Unknown CA" });
  });
  test("reports a device that doesn't trust the hotel's certificate", async () => {
    const g = await gateway(await site("shop.example"));
    await expect(visit(g.port, "shop.example", { ca: [internet.cert] })).rejects.toThrow();
    await expect.poll(() => g.reports.map((r) => r.action)).toEqual(["refused"]);
  });
  test("large transfers in both directions arrive whole", async () => {
    const size = 3_000_000, g = await gateway(await site("shop.example", internet, {}, (s) => { let n = 0; s.on("data", (d) => { if ((n += d.length) === size) s.end("y".repeat(size)); }); }));
    expect((await visit(g.port, "shop.example", {}, "x".repeat(size))).body.length).toBe(size);
  });
  test("traffic that isn't TLS, or hides its name, still passes the engine as it is", async () => {
    const echo = net.createServer((c) => { c.on("error", () => undefined); c.pipe(c); }); open.push(echo);
    await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
    const g = await gateway((echo.address() as net.AddressInfo).port);
    const back = await new Promise<string>((resolve) => { const c = net.connect(g.port, "127.0.0.1", () => c.write("plain words")); c.once("data", (d) => { resolve(String(d)); c.destroy(); }); });
    expect(back).toBe("plain words");
    expect(g.plain()).toContain("plain words");
    expect(g.reports).toMatchObject([{ action: "bypassed", reason: "not_tls", host: null }]);
  });
  test("when the engine stops a request, the browser gets a page that says so", async () => {
    const g = await gateway(await site("shop.example", internet, { ALPNProtocols: ["http/1.1"] }, () => undefined));
    const page = visit(g.port, "shop.example", { ALPNProtocols: ["http/1.1"] });
    await expect.poll(() => g.reports.length).toBe(1);
    g.stop(g.reports[0].inner!);
    expect((await page).body).toMatch(/^HTTP\/1\.1 403 [^]*This page was blocked/);
  });
  test("a download stopped half way is cut off, never finished with a page", async () => {
    const g = await gateway(await site("shop.example", internet, { ALPNProtocols: ["http/1.1"] }, (s) => { s.on("data", () => s.write("half")); }));
    let body = "";
    await new Promise<void>((resolve) => {
      const c = tls.connect({ port: g.port, host: "127.0.0.1", servername: "shop.example", ca: [hotel.cert], ALPNProtocols: ["http/1.1"] }, () => c.write("GET"));
      c.on("data", (d) => { body += d; g.stop(g.reports[0].inner!); }).on("close", () => resolve()).on("error", () => undefined);
    });
    expect(body).toBe("half");
  });
  test("a stranger can't join the readable side", async () => {
    let inner = 0;
    await gateway(await site("shop.example"), { inner: { host: "127.0.0.1", port: 0, source: () => "127.0.0.1", ready: (p: number) => (inner = p) } });
    const closed = await new Promise<boolean>((resolve) => { const c = net.connect(inner, "127.0.0.1"); c.on("close", () => resolve(true)); c.on("error", () => undefined); setTimeout(() => resolve(false), 3000); });
    expect(closed).toBe(true);
  });
});

describe("sites that stay closed", () => {
  test("cover their subdomains, not look-alikes, and staff's own list wins", () => {
    const why = matcher(["banking", "government"], ["intranet.example"]);
    expect(["www.paypal.com", "paypal.com", "tax.service.gov.uk", "my.intranet.example"].map(why)).toEqual(["banking", "banking", "government", "listed"]);
    expect(["notpaypal.com", "paypal.com.evil.example", "icloud.com", "gov.example"].map(why)).toEqual([null, null, null, null]);
  });
});
describe("addresses", () => {
  const networks = [{ id: "port2", role: "HOTSPOT", subnet: "10.10.20.0/24" }, { id: "port5", role: "CORPORATE", subnet: "172.20.0.0/16" }];
  test("a device keeps its own address on the readable side", () => {
    expect(innerSource(1, "172.20.7.9")).toBe("127.65.7.9");
    expect(deviceOf("127.65.7.9", networks)).toBe("172.20.7.9");
    expect(deviceOf("203.0.113.4", networks)).toBe("203.0.113.4");
    expect(gatewayOf("172.20.0.0/16")).toBe("172.20.0.1");
  });
  test("only the internet is ever opened", () => {
    expect(["198.51.100.9", "8.8.8.8", "172.32.0.1"].every(isPublic)).toBe(true);
    for (const a of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.31.0.1", "192.168.1.1", "100.64.0.1", "224.0.0.1", "255.255.255.255", "0.0.0.0"]) expect(isPublic(a), a).toBe(false);
  });
});
