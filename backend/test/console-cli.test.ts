import { beforeEach, describe, expect, it } from "vitest";
import { addAt, complete, COMMANDS, diff, find, removeAt, run, setAt, table, value, words, type Ctx } from "../../cms/app/lib/cli.js";
import type { Plan, State } from "../../cms/app/lib/gateway.js";
import { checkPlan } from "../../network-config-service/src/plan.js";

const plan = (): Plan => ({
  version: 2, routes: [], rules: [{ name: "Printers", from: "port2", to: "port5", protocol: "tcp", port: 9100, action: "accept" }], addressLists: [{ name: "Offices", entries: ["192.0.2.10"] }],
  ports: [
    { portId: "port1", interfaceName: "port1", role: "WAN", mode: "ACCESS", vlanIds: [], name: "Fibre" },
    { portId: "port2", interfaceName: "port2", role: "HOTSPOT", mode: "ACCESS", vlanIds: [], name: "Guest Wi-Fi", subnet: "10.10.20.0/24", internet: true },
    { portId: "port5", interfaceName: "port5", role: "CORPORATE", mode: "ACCESS", vlanIds: [], subnet: "10.10.40.0/24", internet: true },
    { portId: "port4", interfaceName: "port4", role: "VLAN_TRUNK", mode: "TRUNK", vlanIds: [30], tags: [{ id: 30, subnet: "10.10.30.0/24", service: "LAN", name: "Garden", internet: true }] },
  ],
});
let saved: Plan, now: Plan, pending: State["pending"], policy: Record<string, unknown>, calls: string[], out: string[], tones: (string | undefined)[], answers: string[], acts: string[], c: Ctx, reply: (path: string) => unknown;
const typed = async (line: string) => { out = []; tones = []; await run(line, c); return out.join("\n"); };
beforeEach(() => {
  saved = plan(); now = plan(); pending = null; policy = { threats: "watch", networks: {}, traffic: false }; calls = []; out = []; answers = []; acts = []; reply = () => ({});
  c = {
    call: async <T,>(path: string, method = "GET", body?: unknown) => { calls.push([method, path, ...(body === undefined ? [] : [JSON.stringify(body)])].join(" ")); return (path === "/api/security" ? { status: { policy } } : reply(path)) as T; },
    gateway: () => ({ plan: now, state: { config: saved, pending } as State, locked: !!pending, replace: (p) => { now = p; }, act: async (a) => { acts.push(a); return a === "preview" ? { changes: ["Turn off internet for Guest Wi-Fi"] } : {}; } }),
    drafts: {}, print: (t, tone) => { out.push(t); tones.push(tone); }, ask: async (q) => { out.push(q); return answers.shift() ?? ""; }, sleep: async () => {}, save: (name, data) => { calls.push("save " + name.slice(0, 6) + " " + data); }, clear: () => { out = []; },
  };
});

describe("reading what was typed", () => {
  it("keeps quoted text and JSON whole", () => {
    expect(words('set network "Guest Wi-Fi"  off yes|match x')).toEqual(["set", "network", "Guest Wi-Fi", "off", "yes", "|", "match", "x"]);
    expect(words('api put a {"b": ["c d", "}"]} e')).toEqual(["api", "put", "a", '{"b": ["c d", "}"]}', "e"]);
    expect(words('name="Two words" x=""')).toEqual(["name=Two words", "x="]);
    for (const bad of ['say "this', "api put a {", 'x {"a": "b}']) expect(() => words(bad), bad).toThrow("isn’t closed");
  });
  it("reads a value as the kind the setting has", () => {
    expect([value("yes", "internet"), value("off", "internet", true), value("off", "threats", "watch"), value("3600", "lease"), value("300", "name"), value("1", "x", "a")]).toEqual([true, false, "off", 3600, "300", "1"]);
    expect([value("a", "entries"), value("a, b", "z", ["x"]), value("20,30", "vlanIds"), value("", "z", ["x"])]).toEqual([["a"], ["a", "b"], [20, 30], []]);
    expect(() => value("maybe", "internet", true)).toThrow("yes or no");
    expect(() => value("ten", "port", 5)).toThrow("a number");
    expect(() => value("{oops", "x")).toThrow("valid JSON");
  });
});

describe("changing settings", () => {
  it("finds a setting by its place or by its name", () => {
    expect(find(now, ["ports", "port2", "internet"])).toEqual(["ports", 1, "internet"]);
    expect(find(now, ["guest wi-fi"])).toEqual(["ports", 1]);
    expect(find(now, ["vlan30", "subnet"])).toEqual(["ports", 3, "tags", 0, "subnet"]);
    expect(find(now, ["rules", "1"])).toEqual(["rules", 0]);
    now.zones = [{ name: "Garden", networks: ["port5"] }];
    expect(() => find(now, ["garden"])).toThrow("more than one thing. Say where it is: ports, zones");
    expect(() => find(now, ["port2", "nothing"])).toThrow(/There is no “nothing” in ports port2. There is: portId/);
  });
  it("makes edits the gateway accepts", () => {
    setAt(now, ["port2", "internet"], "no");
    setAt(now, ["Offices", "entries"], "192.0.2.10,192.0.2.11");
    addAt(now, ["Offices", "entries", "192.0.2.12"]);
    addAt(now, ["rules", "name=Web", "from=port5", "to=port1", "protocol=tcp", "port=443", "action=accept"]);
    addAt(now, ["addressLists", '{"name":"Till","entries":["192.0.2.20"]}']);
    addAt(now, ["zones", "name=Back", "networks=port5"]);
    removeAt(now, ["rules", "Printers"]);
    expect(checkPlan(now as never)).toEqual([]);
    expect(now.addressLists![0].entries).toEqual(["192.0.2.10", "192.0.2.11", "192.0.2.12"]);
    expect(now.rules.map((r) => r.name)).toEqual(["Web"]);
    expect(now.zones).toEqual([{ name: "Back", networks: ["port5"] }]);
  });
  it("refuses what would damage the settings", () => {
    expect(() => setAt(now, ["port2"], "x")).toThrow();
    expect(() => setAt(now, ["ports", "port2"], "x")).toThrow("more than one setting");
    expect(() => addAt(now, ["port2", "internet", "yes"])).toThrow("isn’t a list");
    expect(() => addAt(now, ["Offices", "entries", "192.0.2.10"])).toThrow("already there");
    for (const k of ["__proto__", "constructor", "a b"]) expect(() => setAt(now, [k], "x"), k).toThrow();
    expect(now).toEqual(plan());
  });
  it("says what is different", () => {
    now.ports[1].internet = false; now.rules = []; delete now.ports[0].name;
    expect(diff(saved, now)).toEqual(["rules: removed name=Printers from=port2 to=port5 protocol=tcp port=9100 action=accept", "ports port1 name: Fibre → not set", "ports port2 internet: yes → no"]);
  });
  it("shares network edits with the pages, and applies them only after yes and keep", async () => {
    expect(await typed('set network "Guest Wi-Fi" internet no')).toContain("network ports port2 internet: yes → no");
    expect([now.ports[1].internet, saved.ports[1].internet, acts]).toEqual([false, true, []]);
    answers = ["no"];
    expect(await typed("apply")).toContain("still here");
    expect(acts).toEqual(["preview"]);
    answers = ["yes"];
    expect(await typed("apply")).toContain("type keep");
    expect(acts).toEqual(["preview", "preview", "apply"]);
    pending = { id: "a", actor: "me", deadline: 1 };
    await expect(typed("set network port2 internet yes")).rejects.toThrow("Type keep or undo first");
    await typed("keep");
    expect(acts.at(-1)).toBe("confirm");
    pending = null;
    await expect(typed("undo")).rejects.toThrow("No network change");
    await typed("discard");
    expect(now).toEqual(saved);
  });
  it("never writes over a security change somebody else made", async () => {
    await typed("set security threats block");
    expect(await typed("show security threats")).toBe("block");
    expect(calls.some((v) => v.startsWith("PUT"))).toBe(false);
    policy = { ...policy, traffic: true }; answers = ["yes"];
    await expect(typed("apply")).rejects.toThrow("Somebody changed");
    await typed("discard"); await typed("set security threats block"); answers = ["yes"];
    await typed("apply");
    expect(calls.at(-1)).toBe('PUT /api/security/policy {"threats":"block","networks":{},"traffic":true}');
    expect(await typed("changes")).toContain("Nothing waits");
  });
});

describe("commands", () => {
  const row = { id: "portal-service", name: "Guest Wi-Fi", state: "running", seconds: 9000, restarts: 0, memoryMb: 50, restart: true };
  it("restart asks first, and waits until the service is really back", async () => {
    let asked = 0;
    reply = (path) => { if (!path.endsWith("/services")) return { ok: true }; asked++; if (asked === 3) throw Error("gone"); return [{ ...row, seconds: asked > 3 ? 1 : 9000 }]; };
    expect(await typed("restart portal-service")).toContain("Nothing was restarted");
    expect(calls).toEqual(["GET /api/appliance/services"]);
    asked = 0; answers = ["yes"];
    expect(await typed("restart portal-service")).toContain("runs again");
    expect(asked).toBe(4);
    expect(calls).toContain("POST /api/appliance/services/portal-service/restart {}");
    answers = ["yes"]; calls = [];
    await typed("restart device");
    expect(calls).toEqual([]);
    answers = ["RESTART"];
    await typed("restart device");
    expect(calls).toEqual(["POST /api/appliance/restart {}"]);
  });
  it("logs follow prints only new lines until it is stopped", async () => {
    const sent = [["a", "b"], ["a", "b"], ["b", "c", "d"]]; let turn = 0;
    reply = () => ({ lines: sent[Math.min(turn++, 2)] });
    c.sleep = async () => { if (turn > 3) throw Error("stopped"); };
    await expect(typed("logs backend 20 follow")).rejects.toThrow("stopped");
    expect(out.filter((v) => !v.startsWith("Waiting"))).toEqual(["a\nb", "c\nd"]);
    expect(calls[0]).toBe("GET /api/appliance/logs?service=backend&lines=20&errors=false");
    await expect(typed("logs backend loud")).rejects.toThrow("isn’t an option");
  });
  it("filters any output, and takes short names", async () => {
    expect(await typed("show network ports | match hotspot")).toMatch(/port2/);
    expect((await typed("show network ports | match hotspot")).split("\n")).toHaveLength(1);
    expect(await typed("sho network ports | not hotspot")).not.toMatch(/HOTSPOT/);
    await expect(typed("re x")).rejects.toThrow("Did you mean remove or restart?");
    await expect(typed("rm -rf /")).rejects.toThrow("There is no command");
    await expect(typed("status | grep x")).rejects.toThrow("After |");
    expect(await typed("# a note")).toBe("");
  });
  it("api stays inside the console and asks before it deletes", async () => {
    reply = () => [{ id: 1, name: "Fast" }];
    expect(await typed("api get wifi/plans")).toBe("#  id  name\n1  1   Fast");
    await typed('api patch /api/wifi/plans/1 {"name": "Slow lane"}');
    expect(calls).toEqual(["GET /api/wifi/plans", 'PATCH /api/wifi/plans/1 {"name":"Slow lane"}']);
    for (const bad of ["//evil.example", "../auth", "wifi/%2e%2e/x", "https://evil.example/x"]) await expect(typed("api get " + bad), bad).rejects.toThrow("isn’t an address");
    await typed("api delete wifi/plans/1");
    expect(calls).toHaveLength(2);
  });
  it("Tab offers what fits", () => {
    expect(complete("pi", c)).toEqual({ start: "", options: ["ping"] });
    expect(complete("show network rules P", c).options).toEqual(["Printers"]);
    expect(complete('set network ports port2 inter', c)).toEqual({ start: "set network ports port2 ", options: ["interfaceName", "internet"] });
    expect(complete("add network for", c).options).toEqual(["forwards"]);
    now.rules[0].name = "All printers";
    expect(complete('show network rules "All', c)).toEqual({ start: "show network rules ", options: ['"All printers"'] });
    expect(complete("status | m", c).options).toEqual(["match"]);
    expect(complete("nonsense x", c).options).toEqual([]);
  });
  it("lines up columns and explains every command", async () => {
    expect(table([{ a: "one", b: true, c: null }, { a: "x", b: false }])).toBe("a    b\none  yes\nx    no");
    const help = await typed("help");
    for (const k of COMMANDS) { expect(help).toContain(k.use); expect(await typed("help " + k.name)).toContain(k.what); }
  });
});
