#!/usr/bin/env node
import http from "node:http";
import { writeFileSync } from "node:fs";
import type { CheckResult, Device, DeviceEvent } from "./types.js";

const SOCKET = process.env.DEVICE_MANAGER_SOCKET_PATH ?? "/run/device-manager/device-manager.sock";

const HELP = `hotelctl — manage the TVs and cast devices on this gateway

Usage:
  hotelctl summary                         Device health at a glance
  hotelctl devices [--status S] [--room R] [--platform P] [--search TEXT]
  hotelctl show <device>                   Details and latest checks
  hotelctl add --ip IP --platform P --kind K [--room R] [--name N] [--brand B] [--mac M] [--cast-built-in]
  hotelctl edit <device> [--room R] [--name N] [--ip IP] [--mac M] [--notes TEXT]
  hotelctl remove <device>
  hotelctl refresh <device>|--all          Probe now instead of waiting for the next sweep
  hotelctl diag <device>                   Run every check and print the fix for the first failure
  hotelctl actions <device>                What this device supports
  hotelctl action <device> <action> [key=value ...] [--out FILE]
  hotelctl discover [--add] [--room-from-name]   Find Cast devices on every network
  hotelctl events [<device>] [--limit N]

<device> is an id, IP, MAC, exact name or room number.
Platforms: chromecast, android-tv, samsung-tizen, lg-webos, philips, generic
Kinds: tv, cast-dongle, stb
Add --json to any command for machine-readable output.
Socket: $DEVICE_MANAGER_SOCKET_PATH (default ${SOCKET})`;

interface Parsed {
  positional: string[];
  flags: Record<string, string | true>;
}

function parse(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[name] = next;
        i++;
      } else flags[name] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

function request(method: string, path: string, body?: unknown, actor = "cli"): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        socketPath: SOCKET,
        path,
        method,
        headers: {
          "x-actor": `${actor}:${process.env.SUDO_USER ?? process.env.USER ?? "root"}`,
          ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown = raw;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            // keep text
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ECONNREFUSED") {
        reject(new Error(`device-manager is not running (no socket at ${SOCKET}). Try: systemctl status device-manager`));
      } else reject(err);
    });
    if (payload) req.write(payload);
    req.end();
  });
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = paint(32);
const yellow = paint(33);
const red = paint(31);
const dim = paint(2);

function statusText(status: string): string {
  return status === "online" ? green(status) : status === "degraded" ? yellow(status) : status === "offline" ? red(status) : dim(status);
}

function visible(s: string): number {
  return s.replace(/\x1b\[[0-9;]*m/g, "").length;
}

function table(rows: string[][]): string {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => visible(r[i] ?? ""))));
  return rows.map((r) => r.map((c, i) => c + " ".repeat(widths[i] - visible(c))).join("  ").trimEnd()).join("\n");
}

function ago(iso?: string): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function printChecks(checks: CheckResult[]): void {
  for (const c of checks) {
    const mark = c.ok === true ? green("✔") : c.ok === false ? red("✘") : dim("–");
    console.log(`  ${mark} ${c.label}: ${c.detail}`);
    if (c.ok === false && c.hint) console.log(`      ${yellow("fix:")} ${c.hint}`);
  }
}

function fail(message: string): never {
  console.error(red(`error: ${message}`));
  process.exit(1);
}

async function call(method: string, path: string, body?: unknown) {
  const res = await request(method, path, body);
  if (res.status >= 400 && res.status !== 422) {
    fail(typeof res.body === "object" && res.body?.message ? res.body.message : `HTTP ${res.status}`);
  }
  return res;
}

const enc = encodeURIComponent;

async function main(): Promise<void> {
  const { positional, flags } = parse(process.argv.slice(2));
  const [cmd, ...rest] = positional;
  const json = Boolean(flags.json);
  const out = (data: unknown, human: () => void) => (json ? console.log(JSON.stringify(data, null, 2)) : human());

  switch (cmd) {
    case undefined:
    case "help":
      console.log(HELP);
      return;

    case "summary": {
      const { body: s } = await call("GET", "/summary");
      out(s, () => {
        console.log(`${s.total} devices: ${green(`${s.byStatus.online} online`)}, ${yellow(`${s.byStatus.degraded} degraded`)}, ${red(`${s.byStatus.offline} offline`)}, ${s.byStatus.unknown} not checked yet`);
        console.log(`${s.casting} casting now · last sweep ${ago(s.lastSweep ?? undefined)}`);
      });
      return;
    }

    case "devices":
    case "ls": {
      const qs = new URLSearchParams();
      for (const k of ["status", "room", "platform", "kind"]) if (typeof flags[k] === "string") qs.set(k, flags[k] as string);
      if (typeof flags.search === "string") qs.set("q", flags.search);
      const { body: devices } = await call("GET", `/devices${qs.size ? `?${qs}` : ""}`);
      out(devices, () => {
        if (!devices.length) return console.log("No devices match.");
        console.log(
          table([
            ["STATUS", "ROOM", "NAME", "PLATFORM", "MODEL", "IP", "MAC", "LAST SEEN"].map(dim),
            ...(devices as Device[]).map((d) => [
              statusText(d.state.status),
              d.roomNumber ?? "-",
              d.name,
              d.platform,
              d.model ?? "-",
              d.ip,
              d.mac ?? "-",
              ago(d.state.lastSeen),
            ]),
          ]),
        );
      });
      return;
    }

    case "show": {
      if (!rest[0]) fail("show needs a device");
      const { body: d } = await call("GET", `/devices/${enc(rest[0])}`);
      out(d, () => {
        const dev = d as Device;
        console.log(`${dev.name}  ${statusText(dev.state.status)}`);
        const rows: [string, string | undefined][] = [
          ["Room", dev.roomNumber],
          ["Kind", dev.kind],
          ["Platform", `${dev.platform}${dev.castBuiltIn && dev.platform !== "chromecast" ? " (Chromecast built-in)" : ""}`],
          ["Brand / model", `${dev.brand} ${dev.model ?? ""}`.trim()],
          ["IP", dev.ip],
          ["MAC", dev.mac],
          ["Serial", dev.serial],
          ["Firmware", dev.firmware],
          ["Power", dev.state.power ?? undefined],
          ["Now playing", dev.state.nowPlaying ? dev.state.nowPlaying.title : undefined],
          ["ADB", dev.state.adbState],
          ["Last seen", ago(dev.state.lastSeen)],
          ["Id", dev.id],
        ];
        for (const [k, v] of rows) if (v) console.log(`  ${dim(k.padEnd(14))}${v}`);
        if (dev.state.checks.length) {
          console.log("\nChecks:");
          printChecks(dev.state.checks);
        }
      });
      return;
    }

    case "add": {
      const body: Record<string, unknown> = {};
      for (const k of ["ip", "platform", "kind", "name", "brand", "model", "mac", "serial", "notes"]) {
        if (typeof flags[k] === "string") body[k] = flags[k];
      }
      if (typeof flags.room === "string") body.roomNumber = flags.room;
      if (flags["cast-built-in"]) body.castBuiltIn = true;
      if (!body.ip || !body.platform || !body.kind) fail("add needs --ip, --platform and --kind");
      const { body: d } = await call("POST", "/devices", body);
      out(d, () => console.log(`Added ${d.name} (${d.id}). First check runs now; see: hotelctl show ${d.ip}`));
      return;
    }

    case "edit": {
      if (!rest[0]) fail("edit needs a device");
      const body: Record<string, unknown> = {};
      for (const k of ["ip", "name", "brand", "model", "mac", "serial", "notes", "platform", "kind"]) {
        if (typeof flags[k] === "string") body[k] = flags[k];
      }
      if (typeof flags.room === "string") body.roomNumber = flags.room;
      const { body: d } = await call("PATCH", `/devices/${enc(rest[0])}`, body);
      out(d, () => console.log(`Updated ${d.name}.`));
      return;
    }

    case "remove":
    case "rm": {
      if (!rest[0]) fail("remove needs a device");
      await call("DELETE", `/devices/${enc(rest[0])}`);
      if (!json) console.log("Removed.");
      return;
    }

    case "refresh": {
      if (flags.all) {
        const { body: devices } = await call("GET", "/devices");
        const ids = (devices as Device[]).map((d) => d.id);
        if (!ids.length) return console.log("No devices.");
        const { body } = await call("POST", "/devices/bulk", { ids, action: "refresh" });
        return out(body, () => {
          const counts: Record<string, number> = {};
          for (const r of body.results) counts[r.message] = (counts[r.message] ?? 0) + 1;
          console.log(Object.entries(counts).map(([k, v]) => `${v} ${statusText(k)}`).join(", "));
        });
      }
      if (!rest[0]) fail("refresh needs a device or --all");
      const { body: d } = await call("POST", `/devices/${enc(rest[0])}/refresh`);
      out(d, () => console.log(`${d.name}: ${statusText(d.state.status)}`));
      return;
    }

    case "diag": {
      if (!rest[0]) fail("diag needs a device");
      const { body: r } = await call("POST", `/devices/${enc(rest[0])}/diagnostics`);
      out(r, () => {
        console.log(`${r.device.name} (${r.device.ip}): ${statusText(r.device.state.status)} — ${r.summary}`);
        printChecks(r.checks);
        if (r.nextStep) console.log(`\n${yellow("Next step:")} ${r.nextStep}`);
      });
      return;
    }

    case "actions": {
      if (!rest[0]) fail("actions needs a device");
      const { body: list } = await call("GET", `/devices/${enc(rest[0])}/actions`);
      out(list, () => {
        if (!list.length) return console.log("This device has no remote actions (reachability monitoring only).");
        console.log(
          table([
            ["ACTION", "WHAT IT DOES", "ARGS"].map(dim),
            ...list.map((a: { key: string; description: string; args?: Record<string, string>; disruptive?: boolean }) => [
              a.key,
              `${a.description}${a.disruptive ? yellow(" (disruptive)") : ""}`,
              a.args ? Object.entries(a.args).map(([k, v]) => `${k}=<${v}>`).join(" ") : "",
            ]),
          ]),
        );
      });
      return;
    }

    case "action": {
      const [ref, action, ...kv] = rest;
      if (!ref || !action) fail("usage: hotelctl action <device> <action> [key=value ...]");
      const args: Record<string, string> = {};
      for (const pair of kv) {
        const i = pair.indexOf("=");
        if (i < 1) fail(`argument "${pair}" must be key=value`);
        args[pair.slice(0, i)] = pair.slice(i + 1);
      }
      const res = await call("POST", `/devices/${enc(ref)}/actions/${enc(action)}`, { args });
      const r = res.body;
      if (json) return console.log(JSON.stringify(r, null, 2));
      console.log(r.ok ? green(r.message) : red(r.message));
      if (r.output) {
        if (r.contentType === "image/png") {
          const file = typeof flags.out === "string" ? flags.out : `screenshot-${Date.now()}.png`;
          writeFileSync(file, Buffer.from(r.output, "base64"));
          console.log(`Saved ${file}`);
        } else if (typeof flags.out === "string") {
          writeFileSync(flags.out, r.output);
          console.log(`Saved ${flags.out}`);
        } else console.log(r.output);
      }
      if (!r.ok) process.exit(2);
      return;
    }

    case "discover": {
      const { body: found } = await call("POST", "/discover");
      if (flags.add) {
        for (const f of found.filter((x: { deviceId: string | null }) => !x.deviceId)) {
          const room = flags["room-from-name"] ? /(\d{2,5})/.exec(f.name)?.[1] : undefined;
          const res = await request("POST", "/devices", {
            name: f.name,
            ip: f.ip,
            castId: f.castId,
            model: f.model,
            platform: /google tv|android|shield|bravia|tv/i.test(f.model ?? "") ? "android-tv" : "chromecast",
            kind: /chromecast/i.test(f.model ?? "") ? "cast-dongle" : "tv",
            ...(room ? { roomNumber: room } : {}),
          });
          f.deviceId = res.status === 201 ? res.body.id : null;
          f.added = res.status === 201;
        }
      }
      out(found, () => {
        if (!found.length) return console.log("No Cast devices answered. Discovery only sees networks this gateway is on.");
        console.log(
          table([
            ["NAME", "MODEL", "IP", "STATE"].map(dim),
            ...found.map((f: { name: string; model?: string; ip: string; deviceId: string | null; added?: boolean }) => [
              f.name,
              f.model ?? "-",
              f.ip,
              f.added ? green("added") : f.deviceId ? dim("known") : yellow("new"),
            ]),
          ]),
        );
        if (!flags.add && found.some((f: { deviceId: string | null }) => !f.deviceId)) console.log(dim("\nRun with --add to add the new ones."));
      });
      return;
    }

    case "events": {
      const limit = typeof flags.limit === "string" ? Number(flags.limit) : 50;
      const path = rest[0] ? `/devices/${enc(rest[0])}/events?limit=${limit}` : `/events?limit=${limit}`;
      const { body: events } = await call("GET", path);
      out(events, () => {
        for (const e of events as DeviceEvent[]) {
          const lvl = e.level === "error" ? red("ERROR") : e.level === "warn" ? yellow("WARN ") : dim("INFO ");
          console.log(`${dim(new Date(e.at).toLocaleString())}  ${lvl}  ${e.type.padEnd(10)} ${e.message}`);
        }
      });
      return;
    }

    default:
      fail(`unknown command "${cmd}". Run hotelctl help.`);
  }
}

main().catch((err) => fail((err as Error).message));
