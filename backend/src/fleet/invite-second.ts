import { prisma } from "../db.js";
import { inviteSecond } from "./second-admin.js";
try {
  const invitation = await inviteSecond(prisma, process.argv[2]);
  if (!invitation) throw Error();
  console.log(invitation);
} catch {
  console.error(
    "Use an unused lowercase username and a Fleet with one active TOTP administrator and no open invitation.",
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
