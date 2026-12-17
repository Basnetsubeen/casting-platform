/**
 * Recovery for a gateway where every Administrator password is lost. Run on the box as root:
 *   docker exec -i <backend container> npx tsx src/reset-admin.ts <username>
 * then type the new password and press Enter. Creates the account if it doesn't exist, makes it an
 * active Administrator and clears any lockout.
 */
import { createInterface } from "node:readline/promises";
import { prisma } from "./db.js";
import { hashPassword, passwordProblem } from "./passwords.js";
import { PrismaUserStore } from "./users.js";

async function main() {
  const username = process.argv[2];
  if (!username) throw new Error("Usage: npx tsx src/reset-admin.ts <username>");
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const password = (await rl.question(`New password for ${username}: `)).trim();
  rl.close();
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);

  const store = new PrismaUserStore(prisma);
  const passwordHash = await hashPassword(password);
  const existing = await store.findByUsername(username);
  if (existing) {
    await store.update(existing.id, { passwordHash, role: "ADMINISTRATOR", active: true, failedLogins: 0, lockedUntil: null });
  } else {
    await store.create({ username, displayName: "Administrator", passwordHash, role: "ADMINISTRATOR" });
  }
  await store.addAudit({ username: "reset-admin", method: "CLI", route: "reset-admin", target: username, status: 200 });
  console.log(`Password reset for ${username}.`);
}

main()
  .catch((error) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
