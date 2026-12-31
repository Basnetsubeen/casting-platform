import { it, expect, vi } from "vitest";
import { registerServices, registerWorkloads, WorkloadRefused } from "../src/services.js";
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

it("restricts custom image actions to audited profile references", async () => {
  const dispatch = vi.fn(async () => []);
  const { app, tokenFor } = await buildTestApp((a) => {
    registerAudit(a);
    registerWorkloads(a, dispatch);
  });
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
    const tech = bearer((await tokenFor("IT_TECHNICIAN")).token);
    const path = "/api/ops/workloads";
    const post = (url: string, headers = admin, payload?: object) =>
      app.inject({ url: path + url, method: "POST", headers, payload });
    expect((await post("/agent/deploy", tech)).statusCode).toBe(403);
    expect((await post("/agent/exec")).statusCode).toBe(400);
    expect((await post("/agent/deploy", admin, { image: "test:latest" })).statusCode).toBe(400);
    expect(dispatch).not.toHaveBeenCalled();
    expect((await post("/agent/deploy")).statusCode).toBe(200);
    expect(dispatch).toHaveBeenCalledWith({ name: "agent", action: "deploy" });
    const audit = await app.users.listAudit(20);
    expect(audit.some(e => e.target === "agent/deploy" && e.status === 202)).toBe(true);
    expect(audit.some(e => e.target === path + "/agent/deploy" && e.status === 200)).toBe(true);
  } finally { await app.close(); }
});

it("lets an administrator put a container on a gateway network, and passes on why the appliance refuses", async () => {
  const dispatch = vi.fn(async (): Promise<never[]> => []);
  const { app, tokenFor } = await buildTestApp((a) => { registerAudit(a); registerWorkloads(a, dispatch); });
  try {
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token), tech = bearer((await tokenFor("IT_TECHNICIAN")).token);
    const put = (payload: object, headers = admin, name = "agent") => app.inject({ url: "/api/ops/workloads/" + name + "/network", method: "PUT", headers, payload });
    expect((await put({ vlan: 4000, address: null }, tech)).statusCode).toBe(403);
    for (const bad of [{}, { vlan: "4000", address: null }, { vlan: 4095, address: null }, { vlan: 4000, address: "10.0.0.300" }, { vlan: 4000, address: null, image: "x" }])
      expect((await put(bad)).statusCode).toBe(400);
    expect((await put({ vlan: 4000, address: null }, admin, "..%2Fx")).statusCode).toBe(400);
    expect(dispatch).not.toHaveBeenCalled();
    expect((await put({ vlan: 4000, address: "10.60.0.5" })).statusCode).toBe(200);
    expect(dispatch).toHaveBeenCalledWith({ name: "agent", network: { vlan: 4000, address: "10.60.0.5" } });
    dispatch.mockRejectedValueOnce(new WorkloadRefused("Another container has this address"));
    const refused = await put({ vlan: 4000, address: "10.60.0.6" });
    expect([refused.statusCode, refused.json().message]).toEqual([409, "Another container has this address"]);
    dispatch.mockRejectedValueOnce(new Error("private details"));
    const lost = await put({ vlan: 4000, address: null });
    expect(lost.statusCode).toBe(503); expect(lost.body).not.toContain("private");
    expect((await app.users.listAudit(20)).some((e) => e.target === "agent/network VLAN 4000" && e.status === 202)).toBe(true);
  } finally { await app.close(); }
});
