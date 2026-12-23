import { describe, expect, it } from "vitest";
import { config, engineArgs, outputFile, tuneArgs, tuning } from "../src/config.js";

const t = (o: object) => tuning.parse(o);
const base = {
  revision: "1", output: { interfaceName: "tv0" },
  inputs: [
    { id: "a", name: "Roof", enabled: true, source: { type: "tuner", adapter: 0, tuning: { system: "DVBT2", frequency: 506_000, plp: 1 } } },
    { id: "b", name: "Line", enabled: true, source: { type: "ip", address: "239.1.1.1", port: 5000 } },
  ],
  services: [{ id: "one", name: "News 24", inputId: "a", sid: 101, address: "239.255.32.1", port: 5000, backup: { inputId: "b", sid: 7 } }],
};
const bad = (over: object) => config.safeParse({ ...base, ...over }).error?.issues.map((i) => i.message).join(" ");

describe("tuning", () => {
  it("gives each system its own frequency unit", () => {
    expect(tuneArgs(0, 1, t({ system: "DVBT2", frequency: 506_000, bandwidth: 7, plp: 2 })).join(" ")).toBe("-a 0 -n 1 -5 DVBT2 -f 506000000 -b 7 -9 2");
    expect(tuneArgs(2, 0, t({ system: "DVBC", frequency: 314_000, symbolRate: 6_900_000, modulation: "qam_256" })).join(" ")).toBe("-a 2 -n 0 -5 DVBC_ANNEX_A -f 314000000 -s 6900000 -m qam_256");
    expect(tuneArgs(1, 0, t({ system: "DVBS2", frequency: 11_727_000, symbolRate: 22_500_000, polarisation: "V", satellite: 2, modulation: "psk_8" })).join(" "))
      .toBe("-a 1 -n 0 -5 DVBS2 -f 11727000 -s 22500000 -m psk_8 -v 13 -S 2 -8 universal -R 0");
  });
  it("asks for a symbol rate and a frequency in the right band", () => {
    expect(tuning.safeParse({ system: "DVBS", frequency: 11_727_000 }).success).toBe(false);
    expect(tuning.safeParse({ system: "DVBT", frequency: 11_727_000 }).success).toBe(false);
    expect(tuning.safeParse({ system: "DVBS", frequency: 506_000, symbolRate: 27_500_000 }).success).toBe(false);
  });
});

describe("config", () => {
  const c = config.parse(base);
  it("binds every channel to the TV port's own address", () => {
    expect(outputFile(c, "a", "10.9.9.1", () => "main")).toBe("239.255.32.1:5000@10.9.9.1/udp/tsid=1/srvname=News_24\t1\t101\n");
    expect(outputFile(c, "b", "10.9.9.1", () => "main")).toBe("");
  });
  it("keeps the service number when the backup takes over", () => {
    expect(outputFile(c, "a", "10.9.9.1", () => "backup")).toBe("");
    expect(outputFile(c, "b", "10.9.9.1", () => "backup")).toBe("239.255.32.1:5000@10.9.9.1/udp/tsid=1/srvname=News_24/newsid=101\t1\t7\n");
  });
  it("listens on the chosen port only", () => {
    const i = config.parse({ ...base, inputs: [base.inputs[0], { ...base.inputs[1], source: { ...base.inputs[1].source, interfaceName: "wan0" } }] }).inputs[1];
    expect(engineArgs(i, c.output, { config: "c", socket: "s" }, (n) => (n === "wan0" ? "10.1.1.1" : null)).slice(0, 2)).toEqual(["-D", "239.1.1.1:5000/udp/ifaddr=10.1.1.1"]);
  });
  it("refuses clashes, loops and anything that could add a line to the engine's file", () => {
    const s = base.services[0];
    expect(bad({ services: [s, { ...s, id: "two" }] })).toMatch(/same address/);
    expect(bad({ inputs: [...base.inputs, { ...base.inputs[0], id: "c" }] })).toMatch(/same tuner/);
    expect(bad({ services: [{ ...s, address: "239.1.1.1" }] })).toMatch(/listens on/);
    expect(bad({ services: [{ ...s, backup: { inputId: "a", sid: 3 } }] })).toMatch(/different input/);
    expect(bad({ services: [{ ...s, inputId: "gone" }] })).toMatch(/no longer exists/);
    expect(bad({ services: [{ ...s, name: "x\n239.0.0.1:1\t1\t*" }] })).toBeTruthy();
    expect(bad({ services: [{ ...s, name: "x/srcaddr=10.0.0.1" }] })).toBeTruthy();
    expect(bad({ services: [{ ...s, address: "10.0.0.1" }] })).toMatch(/multicast/);
  });
});
