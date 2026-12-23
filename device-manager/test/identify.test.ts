import dgram from "node:dgram";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { identify, parseDescription, upnpDescription } from "../src/identify.js";
import { httpJson } from "../src/net.js";

const open: { close: () => void }[] = [];
afterEach(() => { for (const s of open.splice(0)) s.close(); });
const listen = async (handler: http.RequestListener) => {
  const s = http.createServer(handler);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  open.push(s);
  return (s.address() as AddressInfo).port;
};
const nothing = { json: async () => null, port: async () => false, upnp: async () => null };

it("recognises each brand from what the TV reports", async () => {
  const at = (path: string, body: unknown) => async (url: string) => (url.includes(path) ? { status: 200, body } : null);
  expect(await identify("10.0.0.5", { ...nothing, json: at(":8001/api/v2/", { device: { type: "Samsung SmartTV", modelName: "HG50AU800", firmwareVersion: "T-KSU2", wifiMac: "aa:bb:cc:00:00:01" } }) }))
    .toMatchObject({ platform: "samsung-tizen", kind: "tv", brand: "Samsung", model: "HG50AU800", firmware: "T-KSU2" });
  expect(await identify("10.0.0.5", { ...nothing, json: at(":1925/system", { model: "50HFL5214U", softwareversion: "TPN 1.2", serialnumber: "FZ1A2130" }) }))
    .toMatchObject({ platform: "philips", brand: "Philips", model: "50HFL5214U", firmware: "TPN 1.2", serial: "FZ1A2130" });
  expect(await identify("10.0.0.5", { ...nothing, upnp: async () => ({ manufacturer: "LG Electronics", model: "55US662H", serial: "912ABCD" }) }))
    .toMatchObject({ platform: "lg-webos", brand: "LG", model: "55US662H", serial: "912ABCD" });
  const cast = (info: object) => at(":8008/setup/eureka_info", info);
  expect(await identify("10.0.0.5", { ...nothing, port: async (p) => p === 8009, json: cast({ device_info: { manufacturer: "Google Inc.", model_name: "Chromecast" }, build_info: { cast_build_revision: "1.56" } }) }))
    .toMatchObject({ platform: "chromecast", kind: "cast-dongle", brand: "Google", model: "Chromecast", firmware: "1.56" });
  expect(await identify("10.0.0.5", { ...nothing, port: async () => true, json: cast({ device_info: { manufacturer: "CHiQ", model_name: "DVB93" } }) }))
    .toMatchObject({ platform: "android-tv", kind: "tv", brand: "CHiQ", castBuiltIn: true });
  expect(await identify("10.0.0.5", nothing)).toEqual({});
});

it("cleans text a hostile device could send", () => {
  const xml = `<device><manufacturer>LG Electronics</manufacturer><modelName>A\u0000<b>${"x".repeat(500)}</modelName><serialNumber>\n</serialNumber></device>`;
  const d = parseDescription(xml)!;
  expect(d.manufacturer).toBe("LG Electronics");
  expect(d.model ?? "").not.toMatch(/[\u0000-\u001f<>]/);
  expect((d.model ?? "").length).toBeLessThanOrEqual(80);
  expect(d.serial).toBeUndefined();
});

it("reads a UPnP description only from the device's own address", async () => {
  let elsewhere = 0;
  const port = await listen((_q, r) => r.end("<manufacturer>LG Electronics</manufacturer><modelNumber>55US662H</modelNumber>"));
  const trap = await listen((_q, r) => { elsewhere++; r.end("<manufacturer>Trap</manufacturer>"); });
  const udp = dgram.createSocket("udp4");
  await new Promise<void>((r) => udp.bind(0, "127.0.0.1", r));
  open.push(udp);
  let location = `http://localhost:${trap}/x.xml`;
  udp.on("message", (_m, from) => udp.send(`HTTP/1.1 200 OK\r\nLOCATION: ${location}\r\n\r\n`, from.port, from.address));
  expect(await upnpDescription("127.0.0.1", { port: udp.address().port, waitMs: 200 })).toBeNull();
  location = `http://127.0.0.1:${port}/d.xml`;
  expect(await upnpDescription("127.0.0.1", { port: udp.address().port, waitMs: 200 })).toMatchObject({ manufacturer: "LG Electronics", model: "55US662H" });
  expect(elsewhere).toBe(0);
});

it("does not follow redirects or read huge answers", async () => {
  let reached = 0;
  const target = await listen((_q, r) => { reached++; r.end("{}"); });
  const redirect = await listen((_q, r) => { r.writeHead(302, { location: `http://127.0.0.1:${target}/` }); r.end(); });
  expect(await httpJson(`http://127.0.0.1:${redirect}/`)).toBeNull();
  expect(reached).toBe(0);
  const big = await listen((_q, r) => { r.write("x".repeat(400_000)); r.end(); });
  expect(await httpJson(`http://127.0.0.1:${big}/`)).toBeNull();
});
