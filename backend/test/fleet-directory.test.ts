import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { registerFleet } from "../src/fleet/routes.js";
import { projectDirectory } from "../src/fleet/directory.js";
import { registerUserRoutes } from "../src/user-routes.js";
import { eligible } from "../src/fleet/support.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SCOPE_TEST_URL;
it.skipIf(!url)(
  "isolates branches, detail, resources, quality and support on the same IT manager token",
  async () => {
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(new URL(url!).pathname).toBe("/fleet_scope_test");
    const db = new PrismaClient({ datasourceUrl: url });
    const { app, store, tokenFor } = await buildTestApp((a) => {
      registerUserRoutes(a, { fleet: true });
      registerFleet(a, db);
    });
    const root = "/api/fleet/hotels";
    const admin = bearer((await tokenFor("ADMINISTRATOR")).token);
    const tech = await tokenFor("IT_TECHNICIAN");
    const viewer = bearer((await tokenFor("VIEWER")).token);
    const headers = bearer(tech.token);
    const get = (suffix: string) => app.inject({ url: root + suffix, headers });
    const sites = [
      ["APAC", "Harbour Group", "Harbour Grand"],
      ["APAC", "Harbour Group", "Mantra"],
      ["Europe", "Harbour Group", "Harbour Grand"],
      ["APAC", "Other", "Harbour Grand"],
    ].map(([region, siteGroup, brand], i) => ({
      id: randomUUID(),
      name: "qa-site-" + i,
      region,
      siteGroup,
      brand,
    }));
    const assign = async (groups: string[], regions: string[], ids: string[]) => {
      const r = await app.inject({
        url: "/api/users/" + tech.user.id,
        method: "PATCH",
        headers: admin,
        payload: {
          role: "IT_TECHNICIAN",
          fleetAccess: { mode: "limited", groups, regions, sites: ids, brands: ["Harbour Grand"] },
        },
      });
      expect(r.statusCode).toBe(200);
    };
    const at = new Date().toISOString();
    try {
      for (const s of sites) {
        const registered = await app.inject({ method: "POST", url: root, headers: admin, payload: s });
        expect(registered.statusCode).toBe(201);
        const body = {
          version: 1,
          captured: at,
          signals: { checkedAt: Date.now(), services: [{ id: "backend", state: "up" }] },
          controls: [],
          rooms: [{ number: "101", active: true, tablet: at, requests: 0 }],
          devices: [
            {
              id: randomUUID(),
              room: "101",
              kind: "tv",
              platform: "generic",
              status: "online",
              checked: at,
              seen: at,
              brand: "LG",
              model: "55US662H",
            },
          ],
          setup: { expected: 1, waiting: 0 },
          alerts: [{ severity: "critical", title: s.name, kind: "api", since: at, acknowledged: false }],
          directory: {
            users: [{ username: s.name, role: "VIEWER", active: true, locked: false, lastLogin: null }],
            logs: [{ actor: s.name, route: "/api/example", method: "POST", at, status: 200 }],
            more: false,
          },
        };
        const res = await app.inject({
          method: "POST",
          url: "/api/fleet/report/" + s.id,
          headers: bearer(registered.json().key),
          payload: body,
        });
        expect(res.statusCode).toBe(204);
        expect(res.headers["x-fleet-directory"]).toBe("1");
        expect(res.headers["x-fleet-details"]).toBe("1");
      }
      await assign(["Harbour Group"], [], []);
      const ids = async () => (await get("/portfolio/tree")).json().rows.map((r: { id: string }) => r.id);
      expect(await ids()).toEqual([sites[0].id, sites[2].id]);
      expect((await get("?region=APAC&group=Harbour Group")).json().summary.hotels).toBe(1);
      expect((await get("?group=Other")).json().total).toBe(0);
      expect((await get("?q=Mantra")).json().total).toBe(0);
      expect((await get("/" + sites[1].id)).statusCode).toBe(404);
      for (const kind of ["rooms", "checks", "devices", "tablets", "users", "logs", "servers", "alerts"]) {
        const path = "/portfolio/resources?kind=" + kind;
        const res = await get(path + "&region=APAC");
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json().rows).toHaveLength(1);
        expect(res.json().rows[0].id).toBe(sites[0].id);
        expect((await get(path + "&brand=Mantra")).json().rows).toEqual([]);
        expect((await get(path + "&site=" + sites[3].id)).json().rows).toEqual([]);
        if (kind === "logs" || kind === "users")
          expect((await app.inject({ url: root + path, headers: viewer })).statusCode).toBe(403);
      }
      // One site's rooms and devices, for the tree under that site. Another site's id answers 404.
      const rooms = await get("/portfolio/rooms?site=" + sites[0].id);
      expect(rooms.json()).toMatchObject({ live: true, setup: { expected: 1, waiting: 0 }, rooms: [{ number: "101", devices: 1, faults: 0, tablet: "online" }] });
      expect((await get("/portfolio/rooms?site=" + sites[1].id)).statusCode).toBe(404);
      expect((await get("/portfolio/rooms")).statusCode).toBe(400);
      const inRoom = "/portfolio/resources?kind=devices&site=" + sites[0].id + "&room=";
      expect((await get(inRoom + "101")).json().rows[0].item).toMatchObject({ brand: "LG", model: "55US662H" });
      expect((await get(inRoom + "10")).json().rows).toEqual([]);
      expect((await app.inject({ url: "/api/audit", headers })).statusCode).toBe(403);
      expect((await app.inject({ url: "/api/users", headers })).statusCode).toBe(403);
      await assign(["Harbour Group"], ["APAC"], [sites[0].id]);
      expect(await ids()).toEqual([sites[0].id]);
      expect((await get("/" + sites[2].id)).statusCode).toBe(404);
      expect((await get("?site=" + sites[2].id)).json().total).toBe(0);
      expect((await app.inject({ url: "/api/fleet/quality", headers })).json().total).toBe(1);
      const account = await store.findById(tech.user.id);
      expect(eligible(account, sites[0], 443)).toBe(true);
      expect(eligible(account, sites[3], 443)).toBe(false);
      expect(
        (
          await app.inject({
            url: root + "/" + sites[0].id + "/brand",
            headers: admin,
            method: "POST",
            payload: { region: "APAC", siteGroup: "Harbour Group", brand: "Mantra" },
          })
        ).statusCode,
      ).toBe(200);
      expect(await ids()).toEqual([]);
      expect((await get("/" + sites[0].id)).statusCode).toBe(404);
    } finally {
      await db.fleetHotel.deleteMany({ where: { id: { in: sites.map((s) => s.id) } } });
      await app.close();
      await db.$disconnect();
    }
  },
  20000,
);

it("drops raw audit targets, login attempts and account secrets before transmission", async () => {
  const db = {
    user: {
      findMany: async () => [
        {
          username: "staff",
          passwordHash: "secret",
          displayName: "secret",
          role: "VIEWER",
          active: true,
          lastLoginAt: null,
        },
      ],
    },
    auditEvent: {
      findMany: async () => [
        {
          username: "secret",
          target: "secret",
          route: "/api/auth/login",
          method: "POST",
          status: 401,
          at: new Date(),
        },
      ],
    },
  };
  const snap = await projectDirectory(db as unknown as PrismaClient);
  expect(JSON.stringify(snap)).not.toContain("secret");
  expect(snap.logs[0].actor).toBe("Unverified");
});
