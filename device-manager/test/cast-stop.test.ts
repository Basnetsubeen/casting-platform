import { expect, it, vi } from "vitest";
import type { Device } from "../src/types.js";

const said = vi.hoisted(() => ({ next: [] as object[] }));
vi.mock("../src/castv2.js", async (real) => ({ ...(await real<typeof import("../src/castv2.js")>()),
  receiverRequest: async (_ip: string, q: { type: string }) => (q.type === "STOP" ? {} : said.next.length > 1 ? said.next.shift() : said.next[0]) }));
const { castAdapter } = await import("../src/adapters/cast.js");
const film = { applications: [{ appId: "233637DE", displayName: "YouTube", sessionId: "s1" }] }, idle = { applications: [{ appId: "E8C28D3C", isIdleScreen: true }] }, partial = { volume: { level: 1 } };
const stop = async (...next: object[]) => {
  vi.useFakeTimers(); said.next = next;
  const answer = castAdapter.run({ ip: "192.0.2.1", platform: "chromecast" } as Device, "stop-casting", {});
  await vi.runAllTimersAsync(); vi.useRealTimers();
  return answer;
};

it("waits while a real Chromecast closes the app, which takes it a few seconds", async () => {
  expect(await stop(film, partial, film, partial, idle)).toEqual({ ok: true, message: "Stopped YouTube." });
});
it("still says so when the app never closes", async () => {
  expect(await stop(film, film)).toMatchObject({ ok: false });
  expect(await stop(film, partial)).toMatchObject({ ok: false });
});
