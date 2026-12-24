import { buildApp } from "../src/app.js";
import type { Engine } from "../src/engine.js";
import { expect, it } from "vitest";
import { readMenu } from "../src/cam.js";
import { tuning, type Tuning } from "../src/config.js";
import { planned, scan, type ScanState } from "../src/scan.js";
import type { Mux } from "../src/tables.js";
import { readTuner } from "../src/tuners.js";

const state = (): ScanState => ({ running: true, tuner: { adapter: 0, frontend: 0 }, done: 0, total: 0, found: [], startedAt: "", stopped: false });
const mux = (others: Mux["others"] = []): Mux => ({ networkId: 1, streamId: 1, networkName: null, others, services: [{ sid: 1, name: "One", provider: "", kind: "TV", scrambled: false, video: "h264", audio: [], number: 1, pids: [1], pmtPid: 2 }] });

it("lists every channel of a country band once per system", () => {
  const list = planned("australia", ["DVBT"]);
  expect(list[0]).toEqual({ system: "DVBT", frequency: 177_500, bandwidth: 7 });
  expect(list.map((t) => t.frequency)).toEqual(expect.arrayContaining([226_500, 529_500, 690_500])); expect(list).toHaveLength(32);
  expect(planned("europe", ["DVBT", "DVBT2"])).toHaveLength(56);
});

it("skips the second system once a frequency is found", async () => {
  const s = state(), tried: string[] = [];
  await scan(s, planned("europe", ["DVBT", "DVBT2"]).slice(0, 4).map((t) => tuning.parse(t)), false, async (t) => { tried.push(t.system + t.frequency); return t.frequency === 474_000 ? mux() : null; });
  expect(tried).toEqual(["DVBT474000", "DVBT482000", "DVBT2482000"]);
  expect(s).toMatchObject({ running: false, done: 4, total: 4 }); expect(s.found).toHaveLength(1);
});

it("follows the network's own list, once each, and stays on the same kind of signal", async () => {
  const s = state(), tried: Tuning[] = [];
  const first = tuning.parse({ system: "DVBS2", frequency: 11_727_000, symbolRate: 22_500_000, polarisation: "V", satellite: 2 });
  const others: Mux["others"] = [{ system: "DVBS2", frequency: 11_727_000, polarisation: "V", symbolRate: 22_500_000 }, { system: "DVBS", frequency: 11_727_000, polarisation: "H", symbolRate: 27_500_000 }, { system: "DVBC", frequency: 314_000, symbolRate: 6_900_000 }];
  await scan(s, [first], true, async (t) => { tried.push(t); return mux(others); });
  expect(tried.map((t) => t.system + t.polarisation + t.satellite)).toEqual(["DVBS2V2", "DVBSH2"]);
});

it("stops when asked", async () => {
  const s = state();
  await scan(s, planned("europe", ["DVBT"]).map((t) => tuning.parse(t)), false, async () => { s.stopped = true; return mux(); });
  expect(s).toMatchObject({ running: false, found: [] }); expect(s.done).toBe(1);
});

it("reads a tuner's name and systems", () => {
  expect(readTuner("Device Example T2/C (/dev/dvb/adapter0/frontend0) capabilities:\n     CAN_2G_MODULATION\nDVB API Version 5.11, Current v5 delivery system: DVBT\nSupported delivery systems:\n    [DVBT]\n     DVBT2\n     DVBC/ANNEX_A\n"))
    .toEqual({ name: "Example T2/C", systems: ["DVBT", "DVBT2", "DVBC"] });
});

it("reads the card's own screens", () => {
  expect(readMenu({ code: 2, text: "Card\nMain menu\n0 - Cancel\n1 - Status\n2 - Rights\n\n" })).toEqual({ kind: "menu", title: "Card", lines: ["Status", "Rights"] });
  expect(readMenu({ code: 0, text: "Rights\n\nSport until 2027\nBottom\n(0 to cancel)\n" })).toEqual({ kind: "list", title: "Rights", lines: ["Sport until 2027", "Bottom"] });
  expect(readMenu({ code: 253, text: "Enter PIN\n(empty to cancel)\n" })).toEqual({ kind: "question", title: "Enter PIN", hidden: true });
  expect(readMenu({ code: 252, text: "" })).toEqual({ kind: "waiting" });
});

it("frees the tuner as soon as a search is stopped, so what it found can be added", async () => {
  const engine = { config: { inputs: [] }, apply: async () => {}, status: () => ({}) } as unknown as Engine;
  const app = buildApp({ engine, version: () => "3.4", save: async () => {}, ctl: async () => ({ code: 0, text: "" }), tuners: async () => [{ adapter: 0, frontend: 0, name: "T", systems: ["DVBT"], cardSlot: false }],
    // A frequency that never answers, given up only when told to.
    look: async (_t, _f, stopped) => { while (!stopped()) await new Promise((r) => setTimeout(r, 5)); return null; } });
  expect((await app.inject({ method: "POST", url: "/scan", payload: { adapter: 0, plan: "europe" } })).statusCode).toBe(202);
  const put = () => app.inject({ method: "PUT", url: "/config", payload: { revision: "1", output: { interfaceName: null }, services: [], inputs: [{ id: "a", name: "A", enabled: true, source: { type: "tuner", adapter: 0, tuning: { system: "DVBT", frequency: 578_000 } } }] } });
  expect((await put()).statusCode).toBe(409);
  expect((await app.inject({ method: "DELETE", url: "/scan" })).json()).toEqual({ stopping: false });
  expect((await put()).statusCode).toBe(200);
  await app.close();
});
