import { tcpOpen } from "../net.js";
import { text, type CommandRunner } from "../runner.js";
import type { AdbState, Device } from "../types.js";
import { UnknownActionError, type ActionDef, type Adapter, type AdapterContext, type ProbeResult } from "./types.js";

export const ADB_PORT = 5555;
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

const KEY_ACTIONS: Record<string, { label: string; key: number; description: string; disruptive?: boolean }> = {
  wake: { label: "Wake screen", key: 224, description: "Turn the screen on from standby." },
  standby: { label: "Standby", key: 223, description: "Put the TV into standby.", disruptive: true },
  "power-toggle": { label: "Power toggle", key: 26, description: "Press the power button.", disruptive: true },
  home: { label: "Home", key: 3, description: "Go to the home screen.", disruptive: true },
  back: { label: "Back", key: 4, description: "Press Back." },
  "input-source": { label: "Input source", key: 178, description: "Open the input / source selector." },
  "volume-up": { label: "Volume up", key: 24, description: "Raise the volume one step." },
  "volume-down": { label: "Volume down", key: 25, description: "Lower the volume one step." },
  "volume-mute": { label: "Mute toggle", key: 164, description: "Toggle mute." },
};

const ACTIONS: ActionDef[] = [
  { id: "reboot", label: "Reboot", description: "Restart the TV.", disruptive: true },
  ...Object.entries(KEY_ACTIONS).map(([id, a]) => ({ id, label: a.label, description: a.description, disruptive: a.disruptive })),
  {
    id: "launch-app",
    label: "Launch app",
    description: "Open an installed app by package name (for example com.google.android.youtube.tv).",
    args: { package: "Android package name" },
    disruptive: true,
  },
  { id: "foreground-app", label: "Show foreground app", description: "Report which app is on screen." },
  { id: "logs", label: "Collect logs", description: "Fetch the most recent system log lines.", args: { lines: "Number of lines (default 300)" } },
  { id: "screenshot", label: "Screenshot", description: "Capture what is on screen right now." },
];

function serial(device: Device): string {
  return `${device.ip}:${ADB_PORT}`;
}

/** Parses `getprop` output lines like `[ro.product.model]: [DVB93]`. */
export function parseGetprop(output: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const m = /^\[([^\]]+)\]:\s*\[(.*)\]\s*$/.exec(line.trim());
    if (m) props[m[1]] = m[2];
  }
  return props;
}

/** Maps `adb connect` + `adb get-state` output to an authorisation state. */
export function classifyAdb(connectOut: string, stateOut: string, stateErr: string): AdbState {
  const all = `${connectOut}\n${stateOut}\n${stateErr}`.toLowerCase();
  if (/unauthori[sz]ed|failed to authenticate/.test(all)) return "unauthorized";
  if (stateOut.trim() === "device") return "authorized";
  return "unreachable";
}

async function adb(ctx: AdapterContext, args: string[], timeoutMs = 8000) {
  return ctx.runner.run(ctx.adbPath, args, { timeoutMs });
}

export async function adbConnect(ctx: AdapterContext, device: Device): Promise<AdbState> {
  const connect = await adb(ctx, ["connect", serial(device)], 6000);
  if (connect.missing) return "not-installed";
  const state = await adb(ctx, ["-s", serial(device), "get-state"], 4000);
  return classifyAdb(text(connect), text(state), state.stderr);
}

async function shell(ctx: AdapterContext, device: Device, command: string, timeoutMs = 10_000) {
  return adb(ctx, ["-s", serial(device), "shell", command], timeoutMs);
}

const MARK = "__HOTELGW__";

export const adbAdapter: Adapter = {
  id: "adb",
  label: "Android TV (ADB)",
  appliesTo: (d) => d.platform === "android-tv",
  actions: () => ACTIONS,

  async probe(device, ctx): Promise<ProbeResult> {
    const result: ProbeResult = { checks: [], state: {} };
    if (!(await tcpOpen(device.ip, ADB_PORT))) {
      result.state!.adbState = "unreachable";
      result.checks.push({
        id: "adb-port",
        label: "Network debugging (TCP 5555)",
        ok: false,
        detail: "Port 5555 is closed.",
        hint: "On the TV: Settings → Device preferences → About → press Build 7 times, then Developer options → turn on Network debugging (or USB debugging on TVs that combine them).",
      });
      return result;
    }
    result.checks.push({ id: "adb-port", label: "Network debugging (TCP 5555)", ok: true, detail: "Port 5555 accepts connections." });

    const adbState = await adbConnect(ctx, device);
    result.state!.adbState = adbState;
    if (adbState !== "authorized") {
      const hints: Record<Exclude<AdbState, "authorized">, [string, string]> = {
        unauthorized: [
          "The TV has not approved this gateway yet.",
          "On the TV screen, accept 'Allow debugging?' and tick 'Always allow from this computer', then refresh.",
        ],
        unreachable: ["ADB could not open a session.", "Reboot the TV; if it persists, turn Network debugging off and on again."],
        "not-installed": ["The adb tool is not installed on this gateway.", "Install the Debian 'adb' package on the gateway."],
      };
      const [detail, hint] = hints[adbState];
      result.checks.push({ id: "adb-auth", label: "ADB authorisation", ok: false, detail, hint });
      return result;
    }
    result.checks.push({ id: "adb-auth", label: "ADB authorisation", ok: true, detail: "Gateway is authorised on this TV." });

    const out = await shell(
      ctx,
      device,
      `getprop; echo ${MARK}; dumpsys power | grep -m1 mWakefulness=; echo ${MARK}; cat /sys/class/net/eth0/address /sys/class/net/wlan0/address 2>/dev/null`,
    );
    const [props, power, macs] = text(out).split(MARK);
    const p = parseGetprop(props ?? "");
    const wake = /mWakefulness=(\w+)/.exec(power ?? "")?.[1];
    result.state!.power = wake ? (wake === "Awake" ? "on" : "standby") : null;
    const mac = (macs ?? "").split("\n").map((s) => s.trim()).find((s) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s) && s !== "00:00:00:00:00:00");
    result.info = {
      ...(p["ro.product.model"] ? { model: p["ro.product.model"] } : {}),
      ...(p["ro.product.manufacturer"] ? { brand: p["ro.product.manufacturer"] } : {}),
      ...(p["ro.build.display.id"] || p["ro.build.version.incremental"]
        ? { firmware: `Android ${p["ro.build.version.release"] ?? "?"} · ${p["ro.build.display.id"] ?? p["ro.build.version.incremental"]}` }
        : {}),
      ...(p["ro.serialno"] ? { serial: p["ro.serialno"] } : {}),
      ...(mac ? { mac: mac.toUpperCase() } : {}),
    };
    return result;
  },

  async run(device, actionId, args, ctx) {
    const state = await adbConnect(ctx, device);
    if (state !== "authorized") {
      return { ok: false, message: `ADB is ${state} on this TV; run diagnostics for the fix.` };
    }
    const key = KEY_ACTIONS[actionId];
    if (key) {
      const r = await shell(ctx, device, `input keyevent ${key.key}`);
      return r.code === 0 ? { ok: true, message: `${key.label} sent.` } : { ok: false, message: r.stderr || "Key event failed." };
    }
    switch (actionId) {
      case "reboot": {
        await adb(ctx, ["-s", serial(device), "reboot"], 8000);
        return { ok: true, message: "Reboot requested. The TV takes about a minute to come back." };
      }
      case "launch-app": {
        const pkg = (args.package ?? "").trim();
        if (!/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(pkg)) return { ok: false, message: "package must look like com.example.app." };
        const r = await shell(ctx, device, `monkey -p ${pkg} -c android.intent.category.LEANBACK_LAUNCHER 1 || monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`);
        const out = text(r);
        if (/No activities found|monkey aborted/i.test(out)) return { ok: false, message: `${pkg} is not installed or has no launcher.` };
        return { ok: true, message: `Launched ${pkg}.` };
      }
      case "foreground-app": {
        const r = await shell(ctx, device, "dumpsys window | grep -m1 mCurrentFocus");
        const m = /\{[^ ]+ [^ ]+ ([^/}\s]+)/.exec(text(r));
        return { ok: true, message: m ? `Foreground app: ${m[1]}` : "Could not read the foreground app.", output: text(r).trim() };
      }
      case "logs": {
        const lines = Math.min(Math.max(Number(args.lines) || 300, 10), 5000);
        const r = await adb(ctx, ["-s", serial(device), "logcat", "-d", "-t", String(lines)], 20_000);
        return { ok: r.code === 0, message: `Last ${lines} log lines.`, output: text(r), contentType: "text/plain" };
      }
      case "screenshot": {
        const r = await adb(ctx, ["-s", serial(device), "exec-out", "screencap", "-p"], 20_000);
        if (r.code !== 0) return { ok: false, message: r.stderr || "Screenshot failed." };
        // Some TVs' graphics drivers print a line or two before the picture.
        const start = r.stdout.indexOf(PNG);
        if (start < 0) return { ok: false, message: "The TV sent no picture." };
        return { ok: true, message: "Screenshot captured.", output: r.stdout.subarray(start).toString("base64"), contentType: "image/png" };
      }
      default:
        throw new UnknownActionError(actionId);
    }
  },
};

export type { CommandRunner };
