import { afterEach, describe, expect, it } from "vitest";
import { FiasAdapter } from "../src/fias/adapter.js";
import { OhipAdapter, type OhipConfig } from "../src/ohip/adapter.js";
import { FakeIfc, until } from "./fake-ifc.js";

const charge = { number: 41, room: "101", reservationId: "R77", amountCents: 1550, currency: "USD", text: "Wi-Fi Fast" };
const open: { close(): Promise<void> }[] = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); });

describe("a charge over FIAS", () => {
  const connect = async (answerMs = 2000) => {
    const ifc = await FakeIfc.listen();
    const a = new FiasAdapter({ mode: "connect", host: "127.0.0.1", port: ifc.port, keepAliveSec: 60, charset: "utf-8" }, () => undefined, { answerMs });
    a.start();
    open.push({ close: async () => { await a.stop(); await ifc.close(); } });
    await until(() => ifc.types().includes("DR"));
    const sent = async () => { await until(() => ifc.types().includes("PS")); return ifc.records.find((r) => r.type === "PS")!.fields; };
    const answer = (fields: Record<string, string>) => ifc.send({ type: "PA", fields: { "P#": "41", ...fields } });
    return { a, ifc, sent, answer };
  };
  it("is sent in cents, with the room written the way the PMS writes it", async () => {
    const { a, ifc, sent, answer } = await connect();
    ifc.send({ type: "GI", fields: { RN: "0101", "G#": "R77", GN: "Lovelace" } });
    await until(() => a.status().lastEventAt !== null);
    const result = a.charge(charge);
    expect(await sent()).toMatchObject({ RN: "0101", PT: "C", TA: "1550", "P#": "41", "G#": "R77", CT: "Wi-Fi Fast" });
    ifc.send({ type: "PA", fields: { "P#": "40", AS: "OK" } }); // another charge's answer
    answer({ AS: "NG", CT: "No posting" });
    expect(await result).toEqual({ result: "refused", message: "No posting" });
  });
  it("counts as posted only when the PMS says so, and waits during night audit", async () => {
    for (const [AS, result] of [["OK", "posted"], ["NA", "unsent"]]) {
      const { a, sent, answer } = await connect();
      const r = a.charge(charge);
      await sent(); answer({ AS });
      expect((await r).result).toBe(result);
    }
  });
  it("is in doubt when no answer comes or the line drops, and unsent when it was never connected", async () => {
    const silent = await connect(50);
    expect((await silent.a.charge(charge)).result).toBe("unsure");
    const dropped = await connect();
    const r = dropped.a.charge(charge);
    await dropped.sent(); dropped.ifc.drop();
    expect((await r).result).toBe("unsure");
    const never = new FiasAdapter({ mode: "connect", host: "127.0.0.1", port: 1, keepAliveSec: 60, charset: "utf-8" }, () => undefined);
    expect((await never.charge(charge)).result).toBe("unsent");
  });
});

describe("a charge over OHIP", () => {
  const cfg: OhipConfig = { gatewayUrl: "https://gw.example.com/", clientId: "id", clientSecret: "S", appKey: "key", hotelId: "H1", pollSec: 60, transactionCode: "9010", cashierId: "7" };
  const run = async (answers: (number | "lost")[], over: Partial<OhipConfig> = {}, c = charge) => {
    const bodies: any[] = [];
    let tokens = 0;
    const f = (async (url: string, init: RequestInit) => {
      if (url.endsWith("/tokens")) { tokens++; return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 })); }
      bodies.push([url, JSON.parse(String(init.body))]);
      const next = answers.shift()!;
      if (next === "lost") throw Error("reset");
      return new Response("{}", { status: next });
    }) as unknown as typeof fetch;
    const r = await new OhipAdapter({ ...cfg, ...over }, () => undefined, { fetch: f, now: () => 0 }).charge(c);
    return { r: r.result, bodies, tokens };
  };
  it("goes to the guest's reservation in currency units", async () => {
    const { r, bodies } = await run([201]);
    expect(r).toBe("posted");
    expect(bodies[0][0]).toBe("https://gw.example.com/csh/v1/hotels/H1/reservations/R77/charges");
    expect(bodies[0][1].criteria).toMatchObject({ cashierId: 7, charges: [{ transactionCode: "9010", price: { amount: 15.5, currencyCode: "USD" }, postingReference: "WIFI-41" }] });
  });
  it("is sent again only after an expired sign-in", async () => {
    expect(await run([401, 201])).toMatchObject({ r: "posted", tokens: 2 });
    expect((await run([422])).r).toBe("refused");
    for (const doubt of [503, "lost"] as const) { const t = await run([doubt]); expect([t.r, t.bodies.length]).toEqual(["unsure", 1]); }
  });
  it("needs a transaction code and a reservation", async () => {
    expect((await run([], { transactionCode: "" })).r).toBe("unsent");
    expect((await run([], {}, { ...charge, reservationId: null as never })).r).toBe("refused");
  });
});
