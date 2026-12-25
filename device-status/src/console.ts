import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import type { Pair } from "./health.js";
import type { Monitor, Step } from "./monitor.js";
import { ADDRESS } from "./page.js";
import { ask } from "./request.js";
import { ROLES } from "./roles.js";

const SOCKET = process.env.DEVICE_STATUS_SOCKET_PATH ?? "/run/device-status/status.sock";
/** Asked directly, so it works on a silent spare and when the status service is broken. */
const PAIR = process.env.HOTEL_PAIR_SOCKET_PATH ?? "/run/hotel-pair/pair.sock";
type Status = ReturnType<Monitor["status"]>;

/** Serial terminals may only show plain characters. */
export const plain = (text: string) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/·/g, "-").replace(/°/g, "").replace(/[^\x20-\x7e\n]/g, "");
const portLine = (p: Status["ports"][number]) => {
  const mark = { ok: " OK ", attention: "LOOK", lost: "DOWN", off: "  - ", absent: "" }[p.light];
  const far = p.neighbour ? ` -> ${[p.neighbour.device, p.neighbour.port].filter(Boolean).join(" socket ")}` : "";
  return `  [${mark}] Port ${p.id.replace("port", "")}  ${(ROLES[p.role] ?? p.role).padEnd(14)} ${p.text}${p.devices ? `, ${p.devices} device${p.devices === 1 ? "" : "s"}` : ""}${far}`;
};

export function overview(s: Status): string {
  return plain([
    "", "=".repeat(64), `  ${s.light.label.toUpperCase()}`, `  ${s.light.meaning}`, "=".repeat(64),
    ...s.problems.flatMap((p) => [`  ! ${p.what}`, `    ${p.fix}`]), ...(s.problems.length ? [""] : []),
    ...s.ports.filter((p) => p.light !== "absent").map(portLine), "",
    `  Internet: ${{ ok: `works${s.internet.latencyMs === null ? "" : ` (${s.internet.latencyMs} ms)`}`, names: "answers, but website names don't work", down: "no answer", unknown: "not checked yet" }[s.internet.state]}`,
    ...s.heat.map((h) => `  ${h.name}: ${h.celsius} C (limit ${h.limit} C)`),
    `  Version ${s.release ?? "unknown"}, on for ${Math.floor(s.uptimeSeconds / 3600)} h`,
  ].join("\n"));
}
/** From `ip -j addr`. Only the ports and their TV networks, not the inside of the apps. */
export function addresses(json: string): string[] {
  let rows: { ifname?: string; addr_info?: { local?: string }[] }[] = [];
  try { rows = JSON.parse(json || "[]"); } catch { /* No answer reads the same as no address. */ }
  return rows.flatMap(({ ifname = "", addr_info = [] }) => /^(port|vlan)\d+$/.test(ifname) ? addr_info.map((a) => `${ifname.replace(/^port/, "Port ").replace(/^vlan/, "TV network ")}: ${a.local}`) : []);
}
const MENU = `
  1  Show status again
  2  Test the internet, step by step
  3  Find this device (blink the light for 5 minutes)
  4  Recent changes
  5  How to connect a laptop
  6  Switch to the other device of a pair, or let this spare take over
  8  Set network ports back to factory settings (needs the PIN)
  9  Restart the device
`;

async function main() {
  let hidden = false;
  const screen = new Writable({ write: (chunk, _encoding, done) => { if (hidden) done(); else process.stdout.write(chunk, done); } });
  // No history: the up arrow would show the PIN to the next person.
  const lines = createInterface({ input: process.stdin, output: screen, terminal: true, historySize: 0 });
  // A closed line ends this program, and the system starts a fresh one on the port.
  lines.on("close", () => process.exit(0));
  const say = (text: string) => console.log(plain(text));
  const call = async <T>(method: string, path: string, body?: unknown, timeout?: number): Promise<T> => {
    const r = await ask(SOCKET, method, path, body, timeout).catch(() => { throw Error("The status service doesn't answer. Wait a minute, or restart the device with 9."); });
    if (r.status !== 200) throw Error((r.body as { message?: string }).message ?? "That didn't work.");
    return r.body as T;
  };
  const secret = async (question: string) => {
    process.stdout.write(question);
    hidden = true;
    try { return (await lines.question("")).trim(); }
    finally { hidden = false; console.log(); }
  };
  const actions: Record<string, () => Promise<void>> = {
    "1": async () => console.log(overview(await call("GET", "/status"))),
    "2": async () => { say("  Testing..."); for (const s of await call<Step[]>("POST", "/test", {}, 20_000)) say(`  [${s.ok ? " OK " : "FAIL"}] ${s.name}: ${s.detail}`); },
    "3": async () => { await call("POST", "/locate", { minutes: 5 }); say("  The status light blinks blue for 5 minutes."); },
    "4": async () => { for (const h of (await call<{ at: number; text: string }[]>("GET", "/history")).slice(0, 20)) say(`  ${new Date(h.at).toISOString().slice(0, 16).replace("T", " ")} UTC  ${h.text}`); },
    "5": async () => {
      say(`  1. Plug the laptop into the port marked Management.\n  2. Leave its network settings on automatic.\n  3. Open http://${ADDRESS} for status, or http://${ADDRESS}:3000 for the staff console.`);
      const found = addresses(spawnSync("ip", ["-j", "-4", "addr", "show"], { encoding: "utf8" }).stdout ?? "");
      say(["  This device's own addresses:", ...(found.length ? found : ["None yet"]).map((line) => "    " + line)].join("\n"));
    },
    "6": async () => {
      const pair = async (method: string, path: string, body?: unknown) => {
        const r = await ask(PAIR, method, path, body, 15_000).catch(() => { throw Error("The spare device service doesn't answer."); });
        if (r.status !== 200) throw Error((r.body as { message?: string }).message ?? "That didn't work.");
        return r.body as Pair;
      };
      const now = await pair("GET", "/status");
      if (!now.paired) throw Error("This device has no spare.");
      say(now.role === "active" ? "  This device serves the hotel. The spare takes over, and open connections drop for a few seconds."
        : "  This device is the spare. First make sure the other device is off: two devices serving at once break the hotel network.\n  Anything saved on the other device since the last copy is lost.");
      if ((await lines.question("  Type SWITCH to go on: ")).trim() !== "SWITCH") return;
      await pair("POST", "/switch", {});
      say("  Switching. Show the status again in a minute.");
    },
    "8": async () => {
      say("  Guests, TVs and staff lose their connection for about a minute.\n  Every network setting made in the staff console is replaced.");
      const pin = await secret("  PIN (or Enter to cancel): ");
      if (!pin) return;
      say("  Changing. This can take two minutes...");
      const { id } = await call<{ id: string }>("POST", "/network/reset", { pin }, 200_000);
      const keep = (await lines.question("  Check the connection now. Type KEEP within 2 minutes to keep it, or Enter to undo: ")).trim() === "KEEP";
      await call("POST", "/network/settle", { pin, id, keep }, 200_000);
      say(keep ? "  Kept." : "  Undone. The earlier settings are back.");
    },
    "9": async () => {
      if ((await lines.question("  Type RESTART to restart now: ")).trim() !== "RESTART") return;
      // Works even when the status service is the thing that broke.
      await call("POST", "/restart", {}).catch(() => spawnSync("systemctl", ["reboot"], { stdio: "ignore" }));
      say("  Restarting.");
    },
  };
  await actions["1"]().catch((e: Error) => say("  " + e.message));
  for (;;) {
    console.log(MENU);
    const choice = (await lines.question("  Choose a number and press Enter: ")).trim() || "1";
    await (actions[choice] ?? (async () => say("  Choose a number from the list.")))().catch((e: Error) => say("  " + e.message));
  }
}

if (process.argv[1]?.endsWith("console.js")) main().catch((error: Error) => { console.error(error.message); process.exit(1); });
