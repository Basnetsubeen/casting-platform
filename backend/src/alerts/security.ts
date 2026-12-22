import { readFile } from "node:fs/promises";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { CheckResult } from "./engine.js";

const count = z.number().int().min(0).max(1000000).nullable();
export const security = z.strictObject({
  at: z.number().int().positive(),
  login: count, denied: count, ssh: count,
  firewall: z.enum(["drop", "changed", "unknown"]),
});
export type Security = z.infer<typeof security>;

export async function securitySample(db: PrismaClient, now: number): Promise<Security> {
  const at = { gte: new Date(now - 300000), lte: new Date(now) };
  async function incidents(login: boolean) {
    try {
      const n = await db.auditEvent.count({ where: login ?
        { at, route: "/api/auth/login", status: { in: [401, 403, 423] } } :
        { at, route: { not: "/api/auth/login" }, status: 403 } });
      return Math.min(n, 1000000);
    } catch { return null; }
  }
  async function host() {
    if (process.env.CASTING_MONITOR_REQUIRED !== "1") return;
    try {
      const sample = z.object({ at: z.number(), security: security.pick({ ssh: true, firewall: true }) })
        .parse(JSON.parse(await readFile("/run/casting-monitor/status.json", "utf8")));
      if (sample.at * 1000 <= now + 10000 && now - sample.at * 1000 < 100000) return sample.security;
    } catch { /* unavailable is distinct from zero */ }
  }
  const [login, denied, os] = await Promise.all([incidents(true), incidents(false), host()]);
  return { at: now, login, denied, ssh: os?.ssh ?? null, firewall: os?.firewall ?? "unknown" };
}

export function securityFindings(s: Security): CheckResult {
  const result: CheckResult = { conditions: [], skipped: [] };
  for (const [field, threshold, label] of [
    ["login", 8, "Failed console sign-ins"], ["denied", 5, "Forbidden staff actions"],
    ["ssh", 8, "SSH authentication failures"],
  ] as const) {
    const n = s[field], key = "security:" + field;
    if (n === null) result.skipped.push(key);
    else if (n >= threshold) result.conditions.push({ key, kind: "security", page: "system-status",
      severity: n >= threshold * 3 ? "critical" : "warning", title: label + " increased",
      detail: n + " observed over five minutes. Review access logs and verify recent maintenance." });
  }
  if (s.firewall === "unknown") result.skipped.push("security:firewall");
  if (s.firewall === "changed") result.conditions.push({ key: "security:firewall", kind: "security",
    page: "system-status", severity: "critical", title: "Gateway firewall policy changed",
    detail: "Expected input and forward default-drop policies are missing. Check the approved gateway plan." });
  return result;
}
