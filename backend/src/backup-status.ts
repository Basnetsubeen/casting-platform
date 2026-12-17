import { open } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requirePermission } from "./auth.js";

const timestamp = z.string().datetime({ offset: true });
const snapshot = z.object({
  version: z.literal(1),
  observedAt: timestamp,
  configured: z.boolean(),
  runningSince: timestamp.nullable(),
  lastAttempt: z.object({
    startedAt: timestamp,
    finishedAt: timestamp,
    outcome: z.enum(["succeeded", "failed"]),
  }).nullable(),
  lastSuccessAt: timestamp.nullable(),
  overdueAt: timestamp.nullable(),
  alerts: z.array(z.object({ kind: z.enum(["failed", "overdue"]), since: timestamp })).max(2),
});

const MAX_REPORT_BYTES = 8192;
const STALE_AFTER_MS = 15 * 60_000;

export async function readStatus(path: string, now: number) {
  try {
    const file = await open(path, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_REPORT_BYTES) return { available: false } as const;
      const report = snapshot.parse(JSON.parse(await file.readFile("utf8")));
      const age = now - Date.parse(report.observedAt);
      if (age > STALE_AFTER_MS || age < -60_000) return { available: false } as const;
      return { available: true, ...report } as const;
    } finally {
      await file.close();
    }
  } catch {
    return { available: false } as const;
  }
}

const actor = z.object({ id: z.string(), username: z.string() });
const verification = z.object({
  id: z.string(), status: z.enum(["queued", "running", "succeeded", "failed"]),
  actor, requestedAt: timestamp, startedAt: timestamp.optional(),
  finishedAt: timestamp.optional(), message: z.string().optional(),
});

const history = z.array(z.object({
  id: z.string(),
  startedAt: timestamp,
  finishedAt: timestamp,
  outcome: z.enum(["succeeded", "failed"]),
  source: z.enum(["manual", "automatic", "unknown"]),
  actor: actor.nullish(),
  archiveAvailable: z.boolean().optional(),
  verification: verification.optional(),
})).max(50);

export async function readHistory(path: string) {
  const file = await open(join(dirname(path), "history.json"), "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 512 * 1024) throw new Error("Invalid backup history");
    return history.parse(JSON.parse(await file.readFile("utf8")));
  } finally {
    await file.close();
  }
}

type Actor = z.infer<typeof actor>;
function enqueue(socketPath: string, request: Actor | { backupId: string; actor: Actor }): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let result = "";
    socket.setTimeout(5000, () => socket.destroy(new Error("Backup control timed out")));
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.on("error", reject);
    socket.on("data", (chunk: string) => {
      result += chunk;
      if (result.length > 64) socket.destroy(new Error("Invalid backup control response"));
      else if (result.endsWith("\n")) {
        resolve(result.trim());
        socket.destroy();
      }
    });
    socket.on("close", () => reject(new Error("Backup control closed")));
  });
}

export function registerBackupStatus(
  app: FastifyInstance,
  path = "/run/casting-backup-status/status.json",
  now = Date.now,
  socketPath = process.env.CASTING_BACKUP_CONTROL_SOCKET ?? "/run/casting-backup-control/control.sock",
) {
  app.get("/api/ops/backup-status", { preHandler: requirePermission("system.view") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return readStatus(path, now());
  });
  app.get("/api/ops/backups", { preHandler: requirePermission("backups.manage") }, async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    try {
      return await readHistory(path);
    } catch {
      return reply.serviceUnavailable("Backup history is unavailable.");
    }
  });

  app.post("/api/ops/backups", { preHandler: requirePermission("backups.manage") }, async (req, reply) => {
    const { id, username } = req.account!;
    try {
      const result = await enqueue(socketPath, { id, username });
      if (result === "queued") return reply.code(202).send({ status: "queued" });
      if (result === "busy") return reply.conflict("A backup is already queued or running.");
      if (result === "unconfigured") return reply.conflict("Configure appliance backups first.");
    } catch {
      // A lost reply can occur after the appliance has accepted the request.
    }
    return reply.serviceUnavailable("Could not confirm the backup request. Check backup status and history.");
  });

  app.post("/api/ops/backups/:id/verify", { preHandler: requirePermission("backups.manage") }, async (req, reply) => {
    const backupId = (req.params as { id: string }).id;
    if (!/^[a-f0-9]{32}$/.test(backupId)) return reply.badRequest("Invalid backup ID.");
    const { id, username } = req.account!;
    try {
      const result = await enqueue(socketPath, { backupId, actor: { id, username } });
      if (result === "queued") return reply.code(202).send({ status: "queued" });
      if (result === "busy") return reply.conflict("A restore verification is already queued or running.");
      if (result === "missing") return reply.notFound("The selected backup archive is unavailable.");
      if (result === "unconfigured") return reply.conflict("Provision the local verification appliance and its identity first.");
    } catch {
      // Check persisted history if the broker's acknowledgement was lost.
    }
    return reply.serviceUnavailable("Could not confirm the verification request. Check backup history.");
  });
}
