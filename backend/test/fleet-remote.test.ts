import { createHash } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { credentialVersion, relayTokens, requirePermission, requireSignedIn } from "../src/auth.js";
import { mayCross, HubConsole, registerRemote } from "../src/fleet/remote.js";
import { MemoryUserStore } from "../src/users.js";
import { registerAudit } from "../src/audit.js";

const HOTEL = "test-hotel", HOTEL_KEY = "k".repeat(8);
let group: string, accessRevision: number;
let hub: FastifyInstance, hotel: FastifyInstance, link: HubConsole, tokens: Record<string, string>, licence: Date | null, ran: { by: string; role: string; body: unknown }[];

async function account(app: FastifyInstance, username: string, role: "ADMINISTRATOR" | "IT_TECHNICIAN" | "VIEWER") {
  const u = await app.users.create({ username, displayName: username, role, passwordHash: "scrypt$salt$x" });
  return app.jwt.sign({ sub: u.id, username, role, version: credentialVersion(u) } as never);
}
beforeEach(async () => {
  group = "Original operator"; accessRevision = 0; licence = null; ran = [];
  hub = Fastify(); hub.register(sensible); hub.register(jwt, { secret: "hub-secret-hub-secret-hub-secret-1" }); hub.decorate("users", new MemoryUserStore()); registerAudit(hub);
  const db = { fleetHotel: { findFirst: async ({ where }: { where: { AND: { id?: string }[] } }) => (where.AND[0].id === HOTEL ? { id: HOTEL, name: "Test Hotel", keyHash:createHash("sha256").update(HOTEL_KEY).digest("hex"), siteGroup:group, accessRevision } : null) }, siteLicense: { findUnique: async () => (licence ? { expires: licence } : null) } };
  registerRemote(hub, db as never, { preHandler: requireSignedIn }, async (req, reply) => { if (req.headers.authorization !== "Bearer " + HOTEL_KEY) return reply.unauthorized(); });
  hub.post("/api/fleet/report/:id/next", async (_req, reply) => reply.code(204).send());
  await hub.ready();
  tokens = { admin: await account(hub, "ada", "ADMINISTRATOR"), tech: await account(hub, "tim", "IT_TECHNICIAN"), viewer: await account(hub, "vic", "VIEWER"), other: await account(hub, "oz", "ADMINISTRATOR") };

  hotel = Fastify(); hotel.register(sensible); hotel.register(jwt, { secret: "hotel-secret-hotel-secret-hotel-1" }); hotel.decorate("users", new MemoryUserStore()); registerAudit(hotel);
  hotel.get("/api/auth/me", { preHandler: requireSignedIn }, async (req) => ({ username: req.account!.username, role: req.account!.role }));
  hotel.put("/api/network/thing", { preHandler: requirePermission("network.manage") }, async (req) => { ran.push({ by: req.account!.username, role: req.account!.role, body: req.body }); return { saved: true }; });
  hotel.get("/api/evil", async () => ({ href: " java\nscript:alert(1)", fine: "https://ok.example", list: ["JAVASCRIPT:x"] }));
  hotel.get("/api/page", async (_req, reply) => reply.type("text/html").send("<script>1</script>"));
  hotel.get("/api/portal/assets/:id", async (_req, reply) => reply.type("image/png").send(Buffer.from([1, 2, 3])));
  hotel.get("/api/users", { preHandler: requirePermission("users.manage") }, async () => []);
  hotel.post("/api/users", { preHandler: requirePermission("users.manage") }, async () => ({ made: true }));
  await hotel.ready();
  link = new HubConsole(hotel, async (path, body) => {
    const r = await hub.inject({ method: "POST", url: `/api/fleet/report/${HOTEL}${path}`, headers: { authorization: "Bearer " + HOTEL_KEY }, payload: body });
    if (r.statusCode >= 300) throw Error(String(r.statusCode));
    return r.statusCode === 204 ? null : r.json();
  });
});
afterEach(async () => { link.close(); await hub.close(); await hotel.close(); vi.useRealTimers(); });

const as = (who: string) => ({ authorization: "Bearer " + tokens[who] });
/** What the hotel's five-second check does: it says it allows this, and learns whether someone is waiting. */
const check = async (allowed = true) => { const r = await hub.inject({ method: "POST", url: `/api/fleet/report/${HOTEL}/next`, headers: { authorization: "Bearer " + HOTEL_KEY, ...(allowed && { "x-console": "1" }) }, payload: {} }); if (r.headers["x-console"] === "1") link.start(); };
const open = (who = "admin", id = HOTEL) => hub.inject({ method: "POST", url: `/api/fleet/hotels/${id}/console`, headers: as(who) });
const session = async (who = "admin") => { await check(); const r = await open(who); await check(); return r.json().session as string; };
const go = (sid: string, method: "GET" | "PUT" | "POST", path: string, who: string | null = "admin", payload?: object) => hub.inject({ method, url: `/api/fleet/remote/${sid}${path}`, headers: who ? as(who) : {}, payload });

it("runs the hotel's own routes as the person at the hub", async () => {
  const sid = await session();
  expect((await go(sid, "GET", "/api/auth/me")).json()).toEqual({ username: "hub:ada", role: "ADMINISTRATOR" });
  expect((await go(sid, "PUT", "/api/network/thing", "admin", { a: 1 })).json()).toEqual({ saved: true });
  expect(ran).toEqual([{ by: "hub:ada", role: "ADMINISTRATOR", body: { a: 1 } }]);
  expect(relayTokens.size).toBe(0);
});
it("gives a hub technician the technician's rights at the hotel, and a viewer nothing", async () => {
  const sid = await session("tech");
  expect((await go(sid, "GET", "/api/auth/me", "tech")).json().role).toBe("IT_TECHNICIAN");
  expect((await go(sid, "GET", "/api/users", "tech")).statusCode).toBe(403);
  expect((await open("viewer")).statusCode).toBe(403);
});
it("belongs to one person, and needs their sign-in for everything but pictures", async () => {
  const sid = await session();
  expect((await go(sid, "GET", "/api/auth/me", "other")).statusCode).toBe(410);
  expect((await go(sid, "GET", "/api/auth/me", null)).statusCode).toBe(401);
  const picture = await go(sid, "GET", "/api/portal/assets/a1", null);
  expect([picture.statusCode, picture.headers["content-type"], picture.rawPayload.length]).toEqual([200, "image/png", 3]);
});
it("ties controller access and embedded images to one live browser session", async () => {
  const allowed=new Set(["first","second"]);
  hub.staffSessions={active:async sid=>!!sid&&allowed.has(sid),issue:async()=>null};
  const claims=hub.jwt.verify<object>(tokens.admin);
  tokens.admin=hub.jwt.sign({...claims,sid:"first"});
  tokens.second=hub.jwt.sign({...claims,sid:"second"});
  const visit=await session();
  expect((await go(visit,"GET","/api/auth/me","second")).statusCode).toBe(410);
  expect((await go(visit,"GET","/api/portal/assets/a1",null)).statusCode).toBe(200);
  allowed.delete("first");
  expect((await go(visit,"PUT","/api/network/thing","admin",{})).statusCode).toBe(401);
  expect((await go(visit,"GET","/api/portal/assets/a1",null)).statusCode).toBe(410);
  expect(ran).toEqual([]);
});
it("says plainly when the hotel is silent or doesn't allow it", async () => {
  expect((await open()).json().message).toMatch(/just started/);
  vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ["Date"] });
  expect((await open()).json().message).toMatch(/isn’t reporting/);
  await check(false);
  expect((await open()).json().message).toMatch(/turned off at this hotel/);
  expect((await open("admin", "nowhere")).statusCode).toBe(404);
  await check(); licence = new Date(1);
  expect((await open()).statusCode).toBe(403);
});
it("never lets the hub change accounts or answer sign-ins, whatever the address looks like", async () => {
  for (const [m, p] of [["POST", "/api/users"], ["POST", "/api/%75sers"], ["DELETE", "/api/users/1"], ["POST", "/api/auth/login"], ["GET", "/api/auth/passkeys"], ["POST", "/api/ops/review/staff"], ["POST", "/api/ops/review/st%61ff"], ["GET", "/api/fleet/hotels"],
    ["GET", "/health"], ["GET", "/api/../health"], ["GET", "/api/%2e%2e/health"], ["GET", "/api/x%"], ["GET", "//evil.example/api/"], ["POST", "/api/portal/signin"], ["POST", "/api/pair"], ["POST", "/api/os-shell"], ["GET", "/api/os-shell/x/output"], ["POST", "/api/os%2dshell/x/input"], ["POST", "/api/wifi/access/accounts/0a1b2c3d4e5f/certificate"]] as const) expect([p, mayCross(m, p)]).toEqual([p, false]);
  for (const [m, p] of [["GET", "/api/users"], ["GET", "/api/auth/me"], ["POST", "/api/ops/review/security"], ["GET", "/api/wifi/codes?q=a%20b"], ["GET", "/media/files/x"], ["POST", "/api/ops/tablets/expected"], ["POST", "/api/dm/setup/expected"], ["PUT", "/api/security/certificate"]] as const) expect([p, mayCross(m, p)]).toEqual([p, true]);
  const sid = await session();
  expect((await go(sid, "POST", "/api/users", "admin", {})).statusCode).toBe(403);
});
it("doesn't trust what a hotel sends back", async () => {
  const sid = await session();
  expect((await go(sid, "GET", "/api/evil")).json()).toEqual({ href: "", fine: "https://ok.example", list: [""] });
  expect((await go(sid, "GET", "/api/page")).statusCode).toBe(502);
  expect((await go(sid, "GET", "/api/auth/me")).headers["content-security-policy"]).toMatch(/sandbox/);
});
it("lets one person have the same hotel open in two tabs", async () => {
  const first = await session(), second = await session();
  expect([(await go(first, "GET", "/api/auth/me")).statusCode, (await go(second, "GET", "/api/auth/me")).statusCode]).toEqual([200, 200]);
});
it("ends when the person leaves, and after ten quiet minutes", async () => {
  const sid = await session();
  expect((await hub.inject({ method: "DELETE", url: "/api/fleet/remote/" + sid, headers: as("admin") })).statusCode).toBe(204);
  expect((await go(sid, "GET", "/api/auth/me")).statusCode).toBe(410);
  const next = await session();
  vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
  expect((await go(next, "GET", "/api/auth/me")).statusCode).toBe(410);
});
it("keeps the session's name out of the hub's history, and writes the visit in the hotel's", async () => {
  const sid = await session();
  await go(sid, "PUT", "/api/network/thing", "admin", {});
  await vi.waitFor(async () => {
    const at = (await hub.users.listAudit(50));
    expect(JSON.stringify(at)).not.toContain(sid);
    expect(JSON.stringify(at)).toContain(`/api/fleet/hotels/${HOTEL}/console/network/thing`);
    expect(JSON.stringify(await hotel.users.listAudit(50))).toMatch(/"username":"hub:ada".*\/api\/hub-console/s);
  });
});

it("ends a visit even when a property transfers away and back between requests", async () => {
  const sid = await session();
  accessRevision += 2;
  expect((await go(sid, "GET", "/api/portal/assets/a1", null)).statusCode).toBe(410);
});

it("ends image access after the operator changes or the user loses the role", async () => {
  const sid = await session();
  group = "New operator";
  expect((await go(sid, "GET", "/api/portal/assets/a1", null)).statusCode).toBe(410);
  const next = await session();
  const user = (await hub.users.findByUsername("ada"))!;
  await hub.users.update(user.id,{role:"VIEWER"});
  expect((await go(next, "GET", "/api/portal/assets/a1", null)).statusCode).toBe(410);
});

it("checks the user's current permissions again when the appliance picks up a queued change", async () => {
  await check();
  const sid = (await open()).json().session;
  const user = (await hub.users.findByUsername("ada"))!;
  const find = vi.spyOn(hub.users,"findById");
  const pending = go(sid,"PUT","/api/network/thing","admin",{enabled:true}).then(r=>r.statusCode);
  await vi.waitFor(()=>expect(find).toHaveBeenCalledWith(user.id));
  await hub.users.update(user.id,{active:false});
  const poll = await hub.inject({ method:"POST", url:"/api/fleet/report/"+HOTEL+"/console", headers:{authorization:"Bearer "+HOTEL_KEY} });
  expect(poll.statusCode).toBe(204);
  expect(await pending).toBe(410);
  expect(ran).toEqual([]);
});

it("ends open visits when the hotel opts out or its licence expires", async () => {
  const sid = await session();
  await check(false);
  expect((await go(sid,"GET","/api/auth/me")).statusCode).toBe(410);
  const next = await session();
  licence = new Date(0);
  expect((await go(next,"GET","/api/auth/me")).statusCode).toBe(410);
});

it("discards a late answer after a property changes operators", async () => {
  await check();
  const sid = (await open()).json().session;
  const result = go(sid,"GET","/api/auth/me").then(r=>r.statusCode);
  const deliver = (path:string,payload:object) => hub.inject({method:"POST",url:"/api/fleet/report/"+HOTEL+"/console"+path,
    headers:{authorization:"Bearer "+HOTEL_KEY},payload});
  const [job] = (await deliver("",{})).json();
  group = "Different operator";
  await deliver("/answer",{id:job.id,status:200,body:Buffer.from("old response").toString("base64")});
  expect(await result).toBe(410);
});

it("limits live session identity and disconnect to administrators and stops a queued action",async()=>{
  const status=(who:string)=>hub.inject({url:"/api/fleet/hotels/"+HOTEL+"/console-status",headers:as(who)});
  const end=(who:string)=>hub.inject({method:"POST",url:"/api/fleet/hotels/"+HOTEL+"/disconnect",headers:as(who)});
  expect((await status("admin")).json().state).toBe("offline");
  expect((await status("viewer")).statusCode).toBe(403);
  await check(false);
  expect((await status("tech")).json().state).toBe("disabled");
  await check();
  const sid=(await open("tech")).json().session;
  expect((await status("admin")).json()).toMatchObject({state:"available",active:1,visits:[{actor:"tim"}]});
  expect((await status("tech")).json().visits).toBeUndefined();
  expect((await end("tech")).statusCode).toBe(403);
  const pending=go(sid,"PUT","/api/network/thing","tech",{a:1}).then(r=>r.statusCode);
  await new Promise(resolve=>setImmediate(resolve));
  expect((await end("admin")).json().closed).toBe(1);
  expect(await pending).toBe(410);
  expect((await go(sid,"GET","/api/auth/me","tech")).statusCode).toBe(410);
  expect(ran).toEqual([]);
});
