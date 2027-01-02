// A pretend Meraki cloud for the local simulator: six access points, a neighbour, and someone who copies the hotel's Wi-Fi name.
import http from "node:http";

export const WIFI_KEY = "pretend-only-pretend-only-pretend-only-0", WIFI_PLACE = { id: "1/N_1", name: "Simulated hotel" };
const WIFI = "Hotel Guest", NAMES = ["Lobby", "Floor 1", "Floor 2", "Restaurant", "Pool", "Meeting rooms"];
// 2.4 GHz channel, 5 GHz channel and width, phones, and how full each is on that channel.
const START = [[1, 36, 80, 41, 38, 52], [6, 36, 80, 63, 57, 86], [4, 149, 80, 48, 64, 44], [11, 100, 40, 22, 31, 27], [6, 132, 40, 9, 22, 12], [1, 149, 80, 18, 35, 49]];

/** Answers only what the device manager asks. Resolves to its address on this computer. */
export async function pretendWifi() {
  const points = START.map(([low, high, width, phones, lowBusy, highBusy], i) => ({ serial: "SIM-AP-" + (i + 1), name: NAMES[i] + " access point", phones, lowBusy, width,
    radios: [{ index: "0", band: "2.4", channel: low }, { index: "1", band: "5", channel: high }], home: high, highBusy }));
  const busy = (p, r) => Math.round((r.band === "2.4" ? p.lowBusy : r.channel === p.home ? p.highBusy : p.highBusy * 0.5) + 3 * Math.sin(Date.now() / 600_000 + p.phones)), mac = (i) => `02:5a:00:00:0${i}:00`;
  const answers = {
    "/organizations": () => [{ id: "1", name: "Simulated group", api: { enabled: true } }],
    "/organizations/1/networks": () => [{ id: "N_1", name: WIFI_PLACE.name, productTypes: ["wireless"] }],
    "/organizations/1/wireless/ssids/statuses/byDevice": () => ({ items: points.map((p, i) => ({ serial: p.serial, basicServiceSets: p.radios.map((r) => ({ bssid: mac(i).slice(0, -1) + r.index, ssid: { name: WIFI, number: 0, enabled: true },
      radio: { index: r.index, band: r.band, channel: r.channel, channelWidth: r.band === "5" ? p.width : 20, power: r.band === "5" ? 18 : 12, isBroadcasting: true } })) })) }),
    "/organizations/1/devices/availabilities": () => points.map((p, i) => ({ serial: p.serial, name: p.name, mac: mac(i), productType: "wireless", status: "online" })),
    "/organizations/1/wireless/clients/overview/byDevice": () => ({ items: points.map((p) => ({ serial: p.serial, counts: { byStatus: { online: p.phones } } })) }),
    "/organizations/1/wireless/devices/channelUtilization/byDevice": () => points.map((p) => ({ serial: p.serial, byBand: p.radios.map((r) => ({ band: r.band, total: { percentage: busy(p, r) }, nonWifi: { percentage: r.band === "2.4" && p.name.startsWith("Floor 2") ? 24 : 2 } })) })),
    "/networks/N_1/wireless/airMarshal": () => [
      { ssid: "Hotel  Guest", bssids: [{ bssid: "02:66:00:00:00:01", detectedBy: [{ device: "SIM-AP-1", rssi: 41 }] }], channels: [6], wiredMacs: [] },
      ...[1, 1, 6, 11, 11, 44, 157].map((c, i) => ({ ssid: "Neighbour " + i, bssids: [{ bssid: "02:77:00:00:00:0" + i, detectedBy: [{ device: "SIM-AP-" + (1 + (i % 6)), rssi: 12 }] }], channels: [c], wiredMacs: [] })),
    ].map((s) => ({ ...s, lastSeen: Math.floor(Date.now() / 1000), manufacturers: [], types: [] })),
  };
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname.replace("/api/v1", ""), send = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    const p = points.find((x) => path === `/devices/${x.serial}/wireless/radio/overrides`);
    if (!p) return answers[path] ? send(answers[path]()) : send({ errors: ["not found"] }, 404);
    if (req.method === "GET") return send({ serial: p.serial, radios: p.radios });
    let text = ""; req.on("data", (d) => { text += d; });
    req.on("end", () => { for (const r of JSON.parse(text).radios) Object.assign(p.radios.find((x) => x.index === r.index), { channel: r.channel ?? p.home }); send({ serial: p.serial, radios: p.radios }); });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${server.address().port}`;
}
