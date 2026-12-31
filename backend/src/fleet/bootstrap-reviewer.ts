// Offline commissioning only. Reads the second operator's secret from stdin.
// No network listener or reusable alternative to two-person approval.
import { prisma } from "../db.js";
import { hashPassword, passwordProblem } from "../passwords.js";
import { normalizeUsername } from "../users.js";
import { readFileSync } from "node:fs";

try {
  const username = normalizeUsername(process.argv[2] ?? "");
  if (process.stdin.isTTY || !/^[a-z0-9._-]{1,40}$/.test(username)) throw Error();
  const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
  if (password.length < 15 || passwordProblem(password)) throw Error();
  const passwordHash = await hashPassword(password);
  const ids = await prisma.$transaction(async tx => {
    await tx.$executeRaw`LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE`;
    const admins = await tx.user.findMany({ where: { role: "ADMINISTRATOR" }, select: { id: true, active: true } });
    if (admins.length !== 1 || !admins[0].active || await tx.auditEvent.count({ where: { route: "/fleet/bootstrap/reviewer" } })) throw Error();
    const reviewer = await tx.user.create({ data: { username, displayName: username, role: "ADMINISTRATOR", passwordHash } });
    await tx.auditEvent.create({ data: { method: "BOOTSTRAP", route: "/fleet/bootstrap/reviewer", username: "host", target: username, status: 201 } });
    return { primary: admins[0].id, reviewer: reviewer.id };
  });
  console.log(ids);
} catch {
  console.error("Commissioning refused. Check the fleet database, username, secret and existing administrators.");
  process.exitCode = 1;
} finally { await prisma.$disconnect(); }
