// Run by "aurora install" inside this container. It says whether the first password is still in use, and changes only that one.
import { prisma } from "./db.js";
import { stillFirst } from "./first-password.js";
import { hashPassword, passwordProblem } from "./passwords.js";
import { PrismaUserStore } from "./users.js";

process.stdin.setEncoding("utf8");
let input = "";
for await (const chunk of process.stdin) if ((input += chunk).length > 200) throw Error("Password too long.");
const password = input.replace(/\r?\n$/, ""), store = new PrismaUserStore(prisma), user = await stillFirst(store);
if (!password || !user) process.stdout.write(user ? "first\n" : "own\n");
else {
  const problem = password === process.env.ADMIN_PASSWORD ? "Choose another password than the first one." : passwordProblem(password);
  if (problem) { process.stderr.write(problem + "\n"); process.exitCode = 1; }
  else {
    await store.update(user.id, { passwordHash: await hashPassword(password) });
    await prisma.auditEvent.create({ data: { username: "Aurora", method: "AUTO", route: "/users/first-password", target: "The first administrator password was replaced on the gateway", status: 200 } });
    process.stdout.write("changed\n");
  }
}
await prisma.$disconnect();
