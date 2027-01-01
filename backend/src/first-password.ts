import { verifyPassword } from "./passwords.js";
import type { UserStore } from "./users.js";

/** The first administrator, while they still sign in with the password that came with the system. Every gateway made from one image shares it. */
export async function stillFirst(store: Pick<UserStore, "findByUsername">, username = process.env.ADMIN_USERNAME ?? "admin", password = process.env.ADMIN_PASSWORD ?? "") {
  const user = password ? await store.findByUsername(username) : null;
  return user?.active && user.passwordLogin && await verifyPassword(password, user.passwordHash) ? user : null;
}
