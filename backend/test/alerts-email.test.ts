import type { Alert, PrismaClient } from "@prisma/client";
import { createServer } from "node:net";
import { expect, it } from "vitest";
import { REMIND_MS, registerAlertEmail, smtp, type EmailSettings, type Message } from "../src/alerts/email.js";
import { bearer, buildTestApp } from "./helpers.js";

const MIN = 60_000;
const t0 = Date.parse("2026-12-17T03:00:00Z");
const saved = { hotelName: "Harbour View", host: "mail.example.com", from: "alerts@example.com",
  recipients: ["duty@example.com"], user: "alerts", password: "s3cret-value" };
const path = "/api/admin/alerts/email";

async function setup(payload: object | null = saved) {
  const store = { payload };
  const alerts: Alert[] = [];
  const sent: Message[] = [];
  const mail = { error: null as Error | null, refused: [] as string[] };
  const match = (a: Alert, where: Record<string, unknown>) => Object.entries(where).every(([k, w]) => {
    const v = a[k as keyof Alert];
    if (w === null || typeof w !== "object") return v === w;
    const c = w as { not?: null; lt?: Date; gt?: Date; in?: string[] };
    if (c.in) return c.in.includes(v as string);
    if ("not" in c) return v !== null;
    return v !== null && (!c.lt || v < c.lt) && (!c.gt || v > c.gt);
  });
  const db = {
    siteConfig: { findUnique: async () => store.payload && { payload: store.payload },
      upsert: async ({ create }: { create: { payload: object } }) => { store.payload = create.payload; } },
    alert: { findMany: async ({ where }: { where: Record<string, unknown> }) => alerts.filter(a => match(a, where)).map(a => ({ ...a })),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<Alert> }) => {
        for (const a of alerts) if (match(a, where)) Object.assign(a, data);
      } },
  } as unknown as PrismaClient;
  let run!: (now?: number) => Promise<void>;
  const { app, tokenFor } = await buildTestApp(a => {
    ({ run } = registerAlertEmail(a, db, async (_s, m) => { if (mail.error) throw mail.error; sent.push(m); return mail.refused; }));
  });
  const add = (id: string, patch: Partial<Alert> = {}) => {
    const a: Alert = { id, key: id, kind: "iptv", severity: "critical", title: "Fault " + id, detail: "Check it.", page: "iptv",
      openedAt: new Date(t0), clearedAt: null, reopenCount: 0, ackAt: null, ackBy: null, ackNote: null,
      emailedAt: null, remindedAt: null, resolvedEmailedAt: null, ...patch };
    alerts.push(a);
    return a;
  };
  return { app, tokenFor, run, add, sent, mail, store };
}

it("sends nothing until a hotel name, server, From address and recipient are saved", async () => {
  for (const missing of ["hotelName", "host", "from", "recipients"]) {
    const { run, add, sent } = await setup({ ...saved, [missing]: missing === "recipients" ? [] : "" });
    add("a");
    await run(t0 + 60 * MIN);
    expect(sent).toEqual([]);
  }
});

it.each(["isolation:pair","cable:pair:port2:port6"])("sends %s immediately and suppresses repeated notifications", async (key) => {
  const {run,add,sent} = await setup({...saved,thresholdMinutes:60});
  add(key, {kind:"security"});
  await run(t0);
  await run(t0+MIN);
  expect(sent).toHaveLength(1);
});

it("groups alerts past the threshold into one email, once", async () => {
  const { run, add, sent } = await setup();
  for (let i = 0; i < 30; i++) add("c" + i, { openedAt: new Date(t0 + i * 1000) });
  await run(t0 + 4 * MIN);
  expect(sent).toHaveLength(0);
  await run(t0 + 5 * MIN);
  await run(t0 + 6 * MIN);
  expect(sent.map(m => m.subject)).toEqual(["[Harbour View] 30 alerts"]);
  expect(sent[0].text).toContain("Fault c0\nCheck it.\nStarted 5 min ago");
});

it("skips acknowledged alerts, and warnings when they are turned off", async () => {
  const { run, add, sent } = await setup({ ...saved, warnings: false });
  add("a", { ackAt: new Date(t0) });
  add("w", { severity: "warning" });
  await run(t0 + 10 * MIN);
  expect(sent).toEqual([]);
});

it("reports a recovery once the ten-minute reopening window has passed", async () => {
  const { run, add, sent } = await setup();
  const a = add("a");
  add("quiet", { clearedAt: new Date(t0 + MIN) });
  await run(t0 + 5 * MIN);
  a.clearedAt = new Date(t0 + 22 * MIN);
  await run(t0 + 30 * MIN);
  expect(sent).toHaveLength(1);
  await run(t0 + 33 * MIN);
  await run(t0 + 34 * MIN);
  expect(sent.slice(1).map(m => m.subject)).toEqual(["[Harbour View] Resolved: Fault a"]);
  expect(sent[1].text).toContain("Resolved after 22 min");
});

it("reminds about critical alerts every four hours and never about warnings", async () => {
  const { run, add, sent } = await setup();
  add("a"); add("w", { severity: "warning" });
  const first = t0 + 5 * MIN;
  await run(first);
  await run(first + REMIND_MS - MIN);
  expect(sent).toHaveLength(1);
  await run(first + REMIND_MS);
  await run(first + REMIND_MS + MIN);
  expect(sent.slice(1).map(m => m.subject)).toEqual(["[Harbour View] Fault a"]);
  expect(sent[1].text).toContain("Still open.");
});

it("emails again when an alert has stayed critical for five minutes, and only once", async () => {
  for (const emailed of [true, false]) {
    const { run, add, sent } = await setup();
    const worse = t0 + 60 * MIN;
    add("a", { emailedAt: emailed ? new Date(t0) : null, remindedAt: new Date(worse - REMIND_MS + 5 * MIN) });
    await run(worse + MIN);
    expect(sent).toHaveLength(0);
    await run(worse + 5 * MIN);
    await run(worse + 6 * MIN);
    expect(sent).toHaveLength(1);
  }
});

it("replaces the 21st email in an hour with one notice, then pauses and keeps what is waiting", async () => {
  const { run, add, sent } = await setup({ ...saved, thresholdMinutes: 0 });
  let now = t0;
  for (let i = 0; i < 25; i++) { add("n" + i, { openedAt: new Date(now) }); await run(now); now += 2 * MIN; }
  expect(sent).toHaveLength(21);
  expect(sent[20].subject).toBe("[Harbour View] More alerts — open the console");
  await run(now + 60 * MIN);
  expect(sent[21].subject).toBe("[Harbour View] 5 alerts");
});

it("backs off after a failure, shows it, and sends once the server is back", async () => {
  const { app, tokenFor, run, add, sent, mail } = await setup();
  const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
  add("a");
  mail.error = Object.assign(new Error("535 no"), { code: "EAUTH" });
  await run(t0 + 5 * MIN);
  expect((await app.inject({ url: path, headers })).json().lastError.message).toBe("The mail server refused the user name or password.");
  mail.error = null;
  await run(t0 + 5 * MIN + 30_000);
  expect(sent).toHaveLength(0);
  await run(t0 + 6 * MIN);
  expect(sent).toHaveLength(1);
  expect((await app.inject({ url: path, headers })).json().lastError).toBeNull();
});

it("never returns the password, keeps it when blank, clears it on null, and asks for it when the server changes", async () => {
  const { app, tokenFor, store } = await setup();
  const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
  const put = (payload: object) => app.inject({ method: "PUT", url: path, headers, payload });
  const got = await app.inject({ url: path, headers });
  expect(got.json()).toMatchObject({ passwordSet: true, ready: true, thresholdMinutes: 5 });
  expect(got.body).not.toContain("s3cret-value");
  expect((await put({ password: "", thresholdMinutes: 0 })).body).not.toContain("s3cret-value");
  expect(store.payload).toMatchObject({ password: "s3cret-value", thresholdMinutes: 0 });
  expect((await put({ host: "evil.example.net" })).statusCode).toBe(400);
  expect((await put({ host: "new.example.com", password: "other" })).statusCode).toBe(200);
  expect((await put({ password: null })).json().passwordSet).toBe(false);
  for (const bad of [{ port: 0 }, { thresholdMinutes: 61 }, { recipients: Array(11).fill("a@example.com") }, { recipients: ["nope"] },
    { consoleUrl: "javascript:alert(1)" }, { hotelName: "a\nBcc: x@example.com" }]) expect((await put(bad)).statusCode).toBe(400);
  for (const role of ["VIEWER", "FRONT_DESK", "CONTENT_EDITOR"] as const)
    expect((await app.inject({ url: path, headers: bearer((await tokenFor(role)).token) })).statusCode).toBe(403);
});

it("the test button reports the server's answer", async () => {
  const { app, tokenFor, mail, sent } = await setup();
  const headers = bearer((await tokenFor("ADMINISTRATOR")).token);
  const test = () => app.inject({ method: "POST", url: path + "/test", headers });
  expect((await test()).json()).toEqual({ ok: true });
  expect(sent[0].subject).toBe("[Harbour View] Test email");
  mail.refused = ["duty@example.com"];
  expect((await test()).json().message).toBe("Refused by the mail server: duty@example.com");
  mail.error = Object.assign(new Error("connect refused"), { code: "ESOCKET" });
  expect((await test()).statusCode).toBe(502);
});

it("speaks SMTP to a real socket and refuses to send in the clear when STARTTLS is required", async () => {
  let data = "";
  const server = createServer(socket => {
    let body = false;
    socket.write("220 test\r\n");
    socket.on("error", () => {});
    socket.on("data", chunk => {
      const text = chunk.toString();
      if (body) { data += text; if (data.endsWith("\r\n.\r\n")) { body = false; socket.write("250 ok\r\n"); } return; }
      if (/^DATA/i.test(text)) { body = true; socket.write("354 go\r\n"); }
      else if (/^STARTTLS/i.test(text)) socket.write("502 no\r\n");
      else if (/^QUIT/i.test(text)) socket.end("221 bye\r\n");
      else socket.write("250 ok\r\n");
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try {
    const s: EmailSettings = { ...saved, consoleUrl: "", host: "127.0.0.1", port: (server.address() as { port: number }).port,
      security: "none", user: "", password: "", thresholdMinutes: 5, warnings: true };
    const m = { subject: "[Harbour View] Hello", text: "Plain body", html: "<p>Body</p>" };
    expect(await smtp(s, m)).toEqual([]);
    expect(data).toContain("Subject: [Harbour View] Hello");
    expect(data).toContain("Plain body");
    data = "";
    await expect(smtp({ ...s, security: "starttls" }, m)).rejects.toThrow();
    expect(data).toBe("");
  } finally { server.close(); }
});
