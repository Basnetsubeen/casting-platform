import { it, expect, vi } from "vitest";
import { registerServices } from "../src/services.js";
import { registerAudit } from "../src/audit.js";
import { buildTestApp, bearer } from "./helpers.js";

it("restricts service changes and records actions before dispatch and their outcome", async () => {
  const send = vi.fn(async () => {
    throw Error("private details");
  });
  const { app, tokenFor } = await buildTestApp((a) => {
    registerAudit(a);
    registerServices(a, send);
  });
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token),
      view = bearer((await tokenFor("VIEWER")).token),
      tech = bearer((await tokenFor("IT_TECHNICIAN")).token);
    const path = "/api/ops/services";
    const post = (url: string, headers = admin, payload?: object) =>
      app.inject({ url: path + url, method: "POST", headers, payload });
    expect((await post("/radius/start", tech)).statusCode).toBe(403);
    expect((await post("/pms/stop", view)).statusCode).toBe(403);
    expect((await post("/db/restart")).statusCode).toBe(400);
    expect((await post("/snmp/exec")).statusCode).toBe(400);
    expect((await post("/snmp/start", admin, { options: ["other"] })).statusCode).toBe(400);
    expect(send).not.toHaveBeenCalled();
    const result = await post("/radius/restart");
    expect(result.statusCode).toBe(503);
    expect(result.body).not.toContain("private details");
    expect(send).toHaveBeenCalledWith("radius", "restart");
    const audit = await app.users.listAudit(20);
    expect(audit.some((e) => e.target === "radius/restart" && e.status === 202)).toBe(true);
    expect(audit.some((e) => e.target === path + "/radius/restart" && e.status === 503)).toBe(true);
    expect((await app.inject({ url: path, headers: view })).json()).toHaveLength(3);
  } finally {
    await app.close();
  }
});
