import { createServer } from "node:net";
import type { FastifyInstance } from "fastify";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerBackupStatus } from "../src/backup-status.js";
import { bearer, buildTestApp } from "./helpers.js";

const now = "2026-12-12T01:00:00+00:00";
const url = "/api/ops/backup-status";
const report = {
  version: 1, observedAt: now, configured: true, runningSince: null, lastSuccessAt: null, overdueAt: now,
  lastAttempt: { startedAt: now, finishedAt: now, outcome: "failed" },
  alerts: [{ kind: "failed", since: now }, { kind: "overdue", since: now }],
};
let app: FastifyInstance;
let fixture: Awaited<ReturnType<typeof buildTestApp>>;
let actor: { id: string; username: string };
let directory: string;
let file: string;
let admin: Record<string, string>;
let contentEditor: Record<string, string>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "backup-status-"));
  file = join(directory, "status.json");
  fixture = await buildTestApp(app => registerBackupStatus(app, file, () => Date.parse(now), join(directory, "control.sock")));
  app = fixture.app;
  const administrator = await fixture.tokenFor("ADMINISTRATOR");
  admin = bearer(administrator.token);
  actor = { id: administrator.user.id, username: administrator.user.username };
  contentEditor = bearer((await fixture.tokenFor("CONTENT_EDITOR")).token);
});

afterEach(async () => {
  await app.close();
  await rm(directory, { force: true, recursive: true });
});

describe("appliance backup status API", () => {
  it("requires a signed-in user with permission to view system status", async () => {
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: contentEditor })).statusCode).toBe(403);
  });

  it("returns independent failed and overdue alerts and only the public fields", async () => {
    await writeFile(file, JSON.stringify({ ...report, privatePath: "/private", webhookToken: "secret" }));
    const response = await app.inject({ url, headers: admin });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({ available: true, ...report });
  });

  it("marks missing, invalid and stale reports unavailable", async () => {
    expect((await app.inject({ url, headers: admin })).json()).toEqual({ available: false });
    await writeFile(file, "{");
    expect((await app.inject({ url, headers: admin })).json()).toEqual({ available: false });
    await writeFile(file, JSON.stringify({ ...report, observedAt: "2026-12-12T00:44:59+00:00" }));
    expect((await app.inject({ url, headers: admin })).json()).toEqual({ available: false });
  });
});

describe("admin backup history and requests", () => {
  const endpoint = "/api/ops/backups";
  it("denies anonymous, non-admin and disabled accounts at both routes", async () => {
    for (const [method, url] of [["GET", endpoint], ["POST", endpoint], ["POST", endpoint + "/" + "a".repeat(32) + "/verify"]] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
      for (const role of ["IT_TECHNICIAN", "VIEWER", "FRONT_DESK", "CONTENT_EDITOR"] as const) {
        const headers = bearer((await fixture.tokenFor(role)).token);
        expect((await app.inject({ method, url, headers })).statusCode).toBe(403);
      }
      const disabled = bearer((await fixture.tokenFor("ADMINISTRATOR", { active: false })).token);
      expect((await app.inject({ method, url, headers: disabled })).statusCode).toBe(401);
    }
  });

  it("returns saved history to an admin even if the heartbeat is missing", async () => {
    const run = { ...report.lastAttempt, id: "job-1", source: "manual", actor };
    await writeFile(join(directory, "history.json"), JSON.stringify([run]));
    const res = await app.inject({ url: endpoint, headers: admin });
    expect(res.json()).toEqual([run]);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("verifies only the selected backup using the authenticated actor", async () => {
    const backupId = "e".repeat(32);
    const url = endpoint + "/" + backupId + "/verify";
    const replies = ["queued", "busy", "missing", "unconfigured"];
    const seen: unknown[] = [];
    const socket = createServer(client => client.once("data", data => {
      seen.push(JSON.parse(data.toString()));
      client.end(replies.shift() + "\n");
    }));
    await new Promise<void>((resolve, reject) => socket.once("error", reject).listen(join(directory, "control.sock"), resolve));
    try {
      for (const status of [202, 409, 404, 409]) {
        const res = await app.inject({ method: "POST", url, headers: admin, payload: { actor: "spoof", archive: "/other" } });
        expect(res.statusCode).toBe(status);
      }
      expect(seen).toEqual(Array(4).fill({ backupId, actor }));
      expect((await app.inject({ method: "POST", url: endpoint + "/invalid/verify", headers: admin })).statusCode).toBe(400);
    } finally {
      await new Promise<void>(resolve => socket.close(() => resolve()));
    }
    expect((await app.inject({ method: "POST", url, headers: admin })).statusCode).toBe(503);
  });

  it("sends the authenticated account to the appliance and handles a busy or offline service", async () => {
    const replies = ["queued", "busy", "unconfigured"];
    const actors: unknown[] = [];
    const socket = createServer(client => {
      client.once("data", data => {
        actors.push(JSON.parse(data.toString()));
        client.end(replies.shift() + "\n");
      });
    });
    await new Promise<void>((resolve, reject) => socket.once("error", reject).listen(join(directory, "control.sock"), resolve));
    try {
      for (const statusCode of [202, 409, 409]) {
        const res = await app.inject({ method: "POST", url: endpoint, headers: admin, payload: { username: "spoof" } });
        expect(res.statusCode).toBe(statusCode);
      }
      expect(actors).toEqual([actor, actor, actor]);
    } finally {
      await new Promise<void>(resolve => socket.close(() => resolve()));
    }
    expect((await app.inject({ method: "POST", url: endpoint, headers: admin })).statusCode).toBe(503);
  });
});
