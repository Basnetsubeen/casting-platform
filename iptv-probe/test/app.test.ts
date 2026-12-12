import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Prober } from "../src/probe.js";

describe("app", () => {
  const make = () => buildApp(new Prober({ join: async () => {} }));
  it("PUT then GET round-trips", async () => {
    const app = make();
    const put = await app.inject({ method: "PUT", url: "/targets", payload: { interfaceName: "nope0", sources: ["udp://239.1.1.5:1234"] } });
    expect(put.statusCode).toBe(204);
    const got = (await app.inject({ method: "GET", url: "/results" })).json();
    expect(got).toMatchObject({ interfaceName: "nope0", interfaceFound: false, targetCount: 1 });
    expect(got).toHaveProperty("results");
  });
  it("rejects bad bodies", async () => {
    const app = make();
    for (const payload of [{}, { interfaceName: null, sources: ["udp://10.0.0.1:1"] }, { interfaceName: null, sources: Array(2001).fill("udp://239.1.1.5:1") }])
      expect((await app.inject({ method: "PUT", url: "/targets", payload })).statusCode).toBe(400);
  });
});
