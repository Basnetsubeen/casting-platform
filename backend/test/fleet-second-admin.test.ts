import { PrismaClient } from "@prisma/client";
import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { inviteSecond, registerSecond } from "../src/fleet/second-admin.js";
import { base32, newSecret, seal, totp, unseal } from "../src/mfa.js";
import { bearer, buildTestApp } from "./helpers.js";

const url = process.env.FLEET_SECOND_ADMIN_TEST_URL;
it.skipIf(!url)("requires host, candidate and sole administrator, with expiry and one-time approval", async () => {
  expect(new URL(url!).pathname).toBe("/second_admin_test");
  const db = new PrismaClient({ datasourceUrl: url }),
    origin = "http://localhost:3080",
    path = "/api/fleet/second-admin";
  const key = randomBytes(32),
    secret = newSecret(),
    id = "fleet-second-admin-v1";
  const { app, tokenFor } = await buildTestApp((a) => registerSecond(a, db, key, origin));
  const { user, token } = await tokenFor("ADMINISTRATOR");
  const code = (secret: Buffer) => totp(secret, Math.floor(Date.now() / 30000));
  const read = () =>
    db.siteConfig
      .findUniqueOrThrow({ where: { id } })
      .then((row) => row.payload as { uid: string; sealed: string; expires: number });
  const send = (suffix: string, payload: object, source = origin) =>
    app.inject({
      method: "POST",
      url: path + suffix,
      headers: suffix ? { origin: source } : bearer(token),
      payload,
    });
  try {
    expect(await db.user.count()).toBe(0);
    expect(await inviteSecond(db, "second")).toBeNull();
    await db.user.create({
      data: {
        id: user.id,
        username: user.username,
        passwordHash: user.passwordHash,
        role: user.role,
        displayName: "First",
        mfaSecret: seal(key, user.id, secret),
      },
    });
    const issued = (await Promise.all([inviteSecond(db, "second"), inviteSecond(db, "second")])).filter(Boolean);
    expect(issued).toHaveLength(1);
    const old = await read();
    expect(JSON.stringify(old)).not.toContain(issued[0]);
    await db.siteConfig.update({ where: { id }, data: { payload: { ...old, expires: Date.now() - 1 } } });
    const password = randomBytes(24).toString("hex");
    expect((await send("/claim", { token: issued[0], password })).statusCode).toBe(403);
    const invite = await inviteSecond(db, "second");
    const claim = { token: invite, password };
    expect((await send("/claim", claim, "https://other.invalid")).statusCode).toBe(403);
    const setup = await send("/claim", claim);
    expect(setup.statusCode).toBe(200);
    expect((await send("/claim", claim)).statusCode).toBe(403);
    const row = await read(),
      candidate = unseal(key, row.uid, row.sealed);
    expect(setup.json().key).toBe(base32(candidate));
    expect(JSON.stringify(row)).not.toContain(password);
    const proof = { token: setup.json().token, code: code(candidate) };
    const verified = await send("/verify", proof);
    expect(verified.statusCode).toBe(200);
    expect((await send("/verify", proof)).statusCode).toBe(403);
    expect(await db.user.count()).toBe(1);
    const approve = { id: row.uid, action: "approve", receipt: verified.json().receipt, code: code(secret) };
    expect(
      (
        await send("", {
          ...approve,
          receipt: approve.receipt === "ABCDEF123456" ? "123456ABCDEF" : "ABCDEF123456",
        })
      ).statusCode,
    ).toBe(409);
    expect(await db.user.count()).toBe(1);
    expect((await send("", approve)).statusCode).toBe(200);
    expect((await send("", approve)).statusCode).toBe(409);
    expect(await db.user.count({ where: { active: true, mfaSecret: { not: null }, role: "ADMINISTRATOR" } })).toBe(
      2,
    );
    expect(await inviteSecond(db, "third")).toBeNull();
    const events = JSON.stringify(await db.auditEvent.findMany());
    for (const value of [invite, proof.token, approve.receipt, password, verified.json().codes[0]])
      expect(events).not.toContain(value);
  } finally {
    await app.close();
    await db.$disconnect();
  }
});
