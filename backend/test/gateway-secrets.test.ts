import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { expect, it } from "vitest";
import { stillFirst } from "../src/first-password.js";
import { hashPassword } from "../src/passwords.js";
import { sshAuthority } from "../src/fleet/copies.js";
import { MemoryUserStore } from "../src/users.js";

const gateway = createRequire(import.meta.url)("../../os-image/live-build-config/config/includes.chroot/usr/local/sbin/aurora") as {
  ownSecrets(text: string, newDatabase: boolean): string | null;
  adoptSsh(authority: string | null, id: string, agree: (text: string) => Promise<boolean>, dir: string): Promise<string | null>;
};
const image = `# From the image\nPOSTGRES_USER=casting\nPOSTGRES_PASSWORD=shared\nDATABASE_URL=postgresql://casting:shared@db:5432/casting_platform?schema=public\nJWT_SECRET=shared-jwt\nADMIN_PASSWORD="first one"\nPROXY_SHARED_SECRET=shared-proxy\n`;

it("gives two gateways from one image different secrets, once", () => {
  const [a, b] = [gateway.ownSecrets(image, true)!, gateway.ownSecrets(image, true)!].map((t) => parseEnv(t));
  for (const name of ["JWT_SECRET", "PROXY_SHARED_SECRET", "POSTGRES_PASSWORD"]) { expect(a[name]).toMatch(/^[a-f0-9]{64}$/); expect(a[name]).not.toBe(b[name]); }
  expect(new Set([a.JWT_SECRET, a.PROXY_SHARED_SECRET, a.POSTGRES_PASSWORD]).size).toBe(3);
  expect(a.DATABASE_URL).toBe(`postgresql://casting:${a.POSTGRES_PASSWORD}@db:5432/casting_platform?schema=public`);
  expect(a.ADMIN_PASSWORD).toBe("first one");
  expect(gateway.ownSecrets(gateway.ownSecrets(image, true)!, true)).toBeNull();
});

it("leaves the password of a database that exists, or is somewhere else", () => {
  const kept = parseEnv(gateway.ownSecrets(image, false)!);
  expect(kept).toMatchObject({ POSTGRES_PASSWORD: "shared", DATABASE_URL: parseEnv(image).DATABASE_URL });
  expect(kept.JWT_SECRET).not.toBe("shared-jwt");
  expect(parseEnv(gateway.ownSecrets(image.replace("@db:", "@db.example.com:"), true)!)).toMatchObject({ POSTGRES_PASSWORD: "shared" });
});

it("trusts the company's SSH authority only after someone at the gateway agrees", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ssh-")), make = (name: string) => { execFileSync("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(dir, name)]); return readFileSync(join(dir, name + ".pub"), "utf8").trim(); };
  const first = make("first"), second = make("second"), asked: string[] = [], answer = (yes: boolean) => async (t: string) => { asked.push(t); return yes; }, file = (n: string) => join(dir, n);
  const name = execFileSync("/usr/bin/ssh-keygen", ["-lf", file("first.pub")], { encoding: "utf8" }).split(" ")[1];
  expect(await gateway.adoptSsh(null, "hotel-1", answer(true), dir)).toBeNull();
  await gateway.adoptSsh(first, "hotel-1", answer(false), dir);
  expect(existsSync(file("ssh-authority.pub"))).toBe(false);
  expect(asked[0]).toContain(name);
  await gateway.adoptSsh(first, "hotel-1", answer(true), dir);
  expect(readFileSync(file("ssh-authority.pub"), "utf8")).toBe(first.split(" ").slice(0, 2).join(" ") + "\n");
  // The same one asks nothing. Another one does, and a no keeps the first.
  await gateway.adoptSsh(first, "hotel-2", answer(false), dir);
  expect(asked).toHaveLength(2);
  expect(readFileSync(file("ssh-hotel"), "utf8")).toBe("hotel-2\n");
  await gateway.adoptSsh(second, "hotel-2", answer(false), dir);
  expect(asked[2]).toContain("changed");
  expect(readFileSync(file("ssh-authority.pub"), "utf8")).toContain(first.split(" ")[1]);
  for (const bad of ["ssh-ed25519 short", `command="id" ${first}`, first + "\n" + second]) await expect(gateway.adoptSsh(bad, "hotel-2", answer(true), dir), bad).rejects.toThrow();
  expect(sshAuthority(first)).toBe(first.split(" ").slice(0, 2).join(" "));
  expect(sshAuthority("")).toBeNull();
  for (const bad of ["nonsense", `command="id" ${first}`, first + "\n" + second]) expect(() => sshAuthority(bad), bad).toThrow(/FLEET_SSH_AUTHORITY/);
});

it("notices an administrator who still has the password the system came with", async () => {
  const store = new MemoryUserStore(), admin = await store.create({ username: "admin", displayName: "A", role: "ADMINISTRATOR", passwordHash: await hashPassword("from the image") });
  expect((await stillFirst(store, "admin", "from the image"))?.id).toBe(admin.id);
  expect(await stillFirst(store, "admin", "")).toBeNull();
  expect(await stillFirst(store, "nobody", "from the image")).toBeNull();
  await store.update(admin.id, { passwordHash: await hashPassword("their own one") });
  expect(await stillFirst(store, "admin", "from the image")).toBeNull();
});
