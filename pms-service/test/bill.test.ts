import { afterEach, describe, expect, it } from "vitest";
import { FiasAdapter } from "../src/fias/adapter.js";
import { OhipAdapter, type OhipConfig } from "../src/ohip/adapter.js";
import { FakeIfc, until } from "./fake-ifc.js";

const stay = { room: "101", reservationId: "R77" };
const open: { close(): Promise<void> }[] = [];
afterEach(async () => { for (const s of open.splice(0)) await s.close(); });

describe("the bill over FIAS", () => {
  const connect = async (answerMs = 2000, guestBill = true) => {
    const ifc = await FakeIfc.listen();
    const a = new FiasAdapter({ mode: "connect", host: "127.0.0.1", port: ifc.port, keepAliveSec: 60, charset: "utf-8", guestBill }, () => undefined, { answerMs });
    a.start();
    open.push({ close: async () => { await a.stop(); await ifc.close(); } });
    await until(() => ifc.types().includes("DR"));
    const item = (f: Record<string, string>, g = "R77") => ifc.send({ type: "XI", fields: { RN: "101", "F#": "1", "G#": g, DA: "261229", TI: "124753", FD: "Y", ...f } });
    const end = (f: Record<string, string> = {}, g = "R77") => ifc.send({ type: "XB", fields: { RN: "101", "G#": g, BA: "13850", ...f } });
    const asked = (type: string) => until(() => ifc.types().includes(type));
    return { a, ifc, item, end, asked };
  };
  it("asks for bill records only when the hotel turned it on", async () => {
    const wanted = (ifc: FakeIfc) => ifc.records.filter((r) => r.type === "LR").map((r) => r.fields.RI).filter((r) => r.startsWith("X"));
    expect(wanted((await connect()).ifc)).toEqual(["XR", "XI", "XB", "XC"]);
    const off = await connect(2000, false);
    expect(wanted(off.ifc)).toEqual([]);
    expect((await off.a.bill(stay)).result).toBe("unsent");
  });
  it("lists only what the PMS lets the guest see, and totals exactly that", async () => {
    const { a, item, end, asked } = await connect();
    const bill = a.bill(stay);
    await asked("XR");
    item({ BI: "350", BD: "Telephone" });
    item({ BI: "99900", BD: "Someone else" }, "R99");
    item({ BI: "11000", BD: "Room, paid by the company", FD: "N", "F#": "2" });
    item({ BI: "-100", BD: "Discount" });
    end({}, "R99");
    end();
    expect(await bill).toEqual({ result: "ok", currency: null, balanceCents: 250, more: false,
      items: [{ day: "2026-12-29", text: "Telephone", amountCents: 350 }, { day: "2026-12-29", text: "Discount", amountCents: -100 }] });
  });
  it("shows no bill rather than a wrong one", async () => {
    for (const bad of [{ BI: "3,50", BD: "Bar" }, { BI: "350", BD: "Bar", FD: "" }]) {
      const { a, item, end, asked } = await connect();
      const bill = a.bill(stay);
      await asked("XR"); item(bad); end();
      expect((await bill).result).toBe("refused");
    }
    const { a, end, asked } = await connect();
    const bill = a.bill(stay);
    await asked("XR"); end({ AS: "UR", BA: "0" });
    expect((await bill).result).toBe("refused");
    expect((await (await connect(50)).a.bill(stay)).result).toBe("unsent");
  });
  it("answers two TVs in one room with one request", async () => {
    const { a, ifc, end, asked } = await connect();
    const both = [a.bill(stay), a.bill(stay)];
    await asked("XR"); end();
    expect((await Promise.all(both)).map((b) => b.result)).toEqual(["ok", "ok"]);
    expect(ifc.types().filter((t) => t === "XR")).toHaveLength(1);
  });
  it("asks for check-out with the total the guest saw", async () => {
    const { a, ifc, asked } = await connect();
    const out = a.checkOut({ ...stay, balanceCents: 250 });
    await asked("XC");
    expect(ifc.records.find((r) => r.type === "XC")!.fields).toMatchObject({ RN: "101", "G#": "R77", BA: "250" });
    ifc.send({ type: "XC", fields: { RN: "101", "G#": "R77", AS: "OK" } });
    expect(await out).toEqual({ result: "accepted" });
  });
  it("says why a check-out was refused, and is in doubt when nothing comes back", async () => {
    for (const [AS, reason] of [["BM", "balance"], ["CD", "date"], ["NF", "other"]] as const) {
      const { a, ifc, asked } = await connect();
      const out = a.checkOut({ ...stay, balanceCents: 0 });
      await asked("XC"); ifc.send({ type: "XC", fields: { RN: "101", "G#": "R77", AS, CT: "No" } });
      expect(await out).toEqual({ result: "refused", reason, message: "No" });
    }
    expect((await (await connect(50)).a.checkOut({ ...stay, balanceCents: 0 })).result).toBe("unsure");
    const cut = await connect();
    const out = cut.a.checkOut({ ...stay, balanceCents: 0 });
    await cut.asked("XC"); cut.ifc.drop();
    expect((await out).result).toBe("unsure");
  });
});

describe("the bill over OHIP", () => {
  const cfg: OhipConfig = { gatewayUrl: "https://gw.example.com", clientId: "id", clientSecret: "S", appKey: "key", hotelId: "H1", pollSec: 60, cashierId: "7" };
  const amount = (n: number) => ({ amount: n, currencyCode: "USD" });
  const window = (postings: object[], balance: number, over = {}) => ({ folioWindowNo: 1, balance: amount(balance), folios: [{ postings }], ...over });
  const run = (folio: object | number, checkout: number | "lost" = 201) => {
    const calls: { url: string; method: string; body: any }[] = [];
    const f = (async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/tokens")) return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
      calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
      if (init.method === "POST") { if (checkout === "lost") throw Error("reset"); return new Response("{}", { status: checkout }); }
      return typeof folio === "number" ? new Response("{}", { status: folio }) : new Response(JSON.stringify({ reservationFolioInformation: folio }));
    }) as unknown as typeof fetch;
    return { calls, a: new OhipAdapter(cfg, () => undefined, { fetch: f, now: () => 0 }) };
  };
  const folio = { reservationInfo: {}, folioWindows: [
    window([{ transactionDescription: "Dinner", transactionDate: "2026-12-29", debitAmount: amount(25.1) }, { transactionDescription: "Paid", transactionDate: "2026-12-30", creditAmount: amount(5) }], 20.1),
    window([{ transactionDescription: "Secret", debitAmount: amount(9) }], 9, { confidential: true }),
  ] };
  it("asks only for what the guest pays, and leaves out confidential windows", async () => {
    const { a, calls } = run(folio);
    expect(await a.bill(stay)).toEqual({ result: "ok", currency: "USD", balanceCents: 2010, more: false,
      items: [{ day: "2026-12-29", text: "Dinner", amountCents: 2510 }, { day: "2026-12-30", text: "Paid", amountCents: -500 }] });
    expect(calls[0].url).toContain("/csh/v1/hotels/H1/reservations/R77/folios?guestPayOnly=true");
  });
  it("shows no bill when the PMS forbids it or can't be understood", async () => {
    expect((await run({ ...folio, reservationInfo: { allowMobileViewFolio: false } }).a.bill(stay)).result).toBe("refused");
    expect((await run({ folioWindows: [window([{ transactionDescription: "?" }], 1)] }).a.bill(stay)).result).toBe("refused");
    expect((await run({}).a.bill(stay)).result).toBe("refused");
    expect((await run(503).a.bill(stay)).result).toBe("unsent");
  });
  it("checks out only a bill that is settled and unchanged", async () => {
    const paid = { folioWindows: [window([], 0)] };
    const ok = run(paid);
    expect(await ok.a.checkOut({ ...stay, balanceCents: 0 })).toEqual({ result: "accepted" });
    expect(ok.calls[1]).toMatchObject({ method: "POST", body: { reservation: { hotelId: "H1", reservationIdList: [{ type: "Reservation", id: "R77" }], cashierId: 7, mobileCheckout: true }, verificationOnly: false } });
    const owing = run(folio);
    expect(await owing.a.checkOut({ ...stay, balanceCents: 2010 })).toMatchObject({ result: "refused", reason: "unpaid" });
    expect(await owing.a.checkOut({ ...stay, balanceCents: 0 })).toMatchObject({ result: "refused", reason: "balance" });
    expect(owing.calls.every((c) => c.method === "GET")).toBe(true);
    expect((await run(paid, 422).a.checkOut({ ...stay, balanceCents: 0 })).result).toBe("refused");
    expect((await run(paid, "lost").a.checkOut({ ...stay, balanceCents: 0 })).result).toBe("unsure");
    expect((await run({ ...paid, reservationInfo: { allowMobileCheckout: false } }).a.checkOut({ ...stay, balanceCents: 0 })).result).toBe("refused");
  });
});
