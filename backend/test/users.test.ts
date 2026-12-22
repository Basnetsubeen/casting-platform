import { describe, expect, it } from "vitest";
import { verifyPassword } from "../src/passwords.js";
import { ensureBootstrapAdmin, MemoryUserStore, toPublicUser } from "../src/users.js";

const base = { displayName: "Test", passwordHash: "scrypt$00$00", role: "VIEWER" as const };

describe("user store", () => {
  it("normalizes usernames", async () => {
    const store = new MemoryUserStore();
    const u = await store.create({ ...base, username: " Admin " });
    expect(u.username).toBe("admin");
    expect((await store.findByUsername("ADMIN"))?.id).toBe(u.id);
    await expect(store.create({ ...base, username: "admin" })).rejects.toThrow();
  });

  it("bootstraps once", async () => {
    const store = new MemoryUserStore();
    expect(await ensureBootstrapAdmin(store, "admin", "initial-pass-1")).toBe(true);
    const admin = await store.findByUsername("admin");
    expect(admin?.role).toBe("ADMINISTRATOR");
    expect(await verifyPassword("initial-pass-1", admin!.passwordHash)).toBe(true);
    expect(await ensureBootstrapAdmin(store, "admin", "initial-pass-1")).toBe(false);
    expect(await store.count()).toBe(1);
  });

  it("toPublicUser omits the hash and lists permissions", async () => {
    const store = new MemoryUserStore();
    const u = await store.create({ ...base, username: "frontdesk", role: "FRONT_DESK" });
    const pub = toPublicUser(u);
    expect(JSON.stringify(pub)).not.toContain("scrypt");
    expect(pub).toMatchObject({ username: "frontdesk", role: "FRONT_DESK", roleLabel: "Front desk", active: true, locked: false });
    expect(pub.permissions).toContain("devices.control");
  });

  it("reports a lock only while it lasts", async () => {
    const store = new MemoryUserStore();
    const u = await store.create({ ...base, username: "x" });
    expect(toPublicUser(await store.update(u.id, { lockedUntil: new Date(Date.now() + 60_000) })).locked).toBe(true);
    expect(toPublicUser(await store.update(u.id, { lockedUntil: new Date(Date.now() - 1) })).locked).toBe(false);
  });

  it("audit is newest first and limited", async () => {
    const store = new MemoryUserStore();
    for (const route of ["/a", "/b", "/c"]) {
      await store.addAudit({ username: "admin", method: "POST", route, target: route, status: 200 });
    }
    const rows = await store.listAudit(2);
    expect(rows.map((r) => r.route)).toEqual(["/c", "/b"]);
  });
});

it("commissions a site with a salt and verifier only and never restores the bootstrap password over an existing account", async () => {
  const store = new MemoryUserStore();
  const {hashPassword} = await import("../src/passwords.js");
  const password = "initial password for QA";
  const setting = (await hashPassword(password)).split("$").slice(1).join(":");
  await expect(ensureBootstrapAdmin(store,"admin","", "invalid",true)).rejects.toThrow();
  await expect(ensureBootstrapAdmin(store,"admin","admin123","",true)).rejects.toThrow();
  await expect(ensureBootstrapAdmin(store,"admin",password,setting,true)).rejects.toThrow();
  expect(await ensureBootstrapAdmin(store,"admin","",setting,true)).toBe(true);
  const user = (await store.findByUsername("admin"))!;
  expect(await verifyPassword(password,user.passwordHash)).toBe(true);
  await store.update(user.id,{passwordHash:await hashPassword("new controller password")});
  expect(await ensureBootstrapAdmin(store,"admin","",setting,true)).toBe(false);
  expect(await verifyPassword(password,(await store.findById(user.id))!.passwordHash)).toBe(false);
});
