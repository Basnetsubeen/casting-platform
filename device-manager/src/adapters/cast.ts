import { nameOf } from "../cast-live.js";
import { activeApp, hasAppSnapshot, receiverRequest } from "../castv2.js";
import { httpJson, tcpOpen } from "../net.js";
import type { Device } from "../types.js";
import { UnknownActionError, type ActionDef, type Adapter, type ProbeResult } from "./types.js";

interface EurekaInfo {
  name?: string;
  build_info?: { cast_build_revision?: string; system_build_number?: string };
  device_info?: { model_name?: string; manufacturer?: string; mac_address?: string };
  mac_address?: string;
  wifi?: { signal_level?: unknown };
}

const ACTIONS: ActionDef[] = [
  { id: "stop-casting", label: "Stop casting", description: "Stop whatever is being cast right now.", disruptive: true },
  {
    id: "set-volume",
    label: "Set volume",
    description: "Set the receiver volume.",
    args: { level: "Volume, 0 to 100" },
  },
  { id: "mute", label: "Mute", description: "Mute the receiver." },
  { id: "unmute", label: "Unmute", description: "Unmute the receiver." },
  {
    id: "launch-app",
    label: "Launch Cast app",
    description: "Open a Cast receiver app by its app ID (CC1AD845 is the default media receiver).",
    args: { appId: "Cast app ID" },
  },
  {
    id: "reboot",
    label: "Reboot",
    description: "Ask the device to reboot. Older Chromecast firmware only; newer firmware refuses.",
    disruptive: true,
  },
];

export const castAdapter: Adapter = {
  id: "cast",
  label: "Google Cast",
  appliesTo: (d) => d.platform === "chromecast" || d.castBuiltIn,
  actions: () => ACTIONS,

  async probe(device: Device): Promise<ProbeResult> {
    // Reset on every probe, so an old reading never outlives the device.
    const result: ProbeResult = { checks: [], state: { wifiSignal: null } };
    const portOpen = await tcpOpen(device.ip, 8009);
    if (!portOpen) {
      result.checks.push({
        id: "cast-port",
        label: "Cast service (TCP 8009)",
        ok: false,
        detail: "Port 8009 is closed or unreachable.",
        hint:
          device.platform === "chromecast"
            ? "Check the dongle has power (use the wall adapter, not the TV USB port) and is on the TV network."
            : "Make sure Chromecast built-in is enabled on the TV and the TV is not in deep standby.",
      });
      return result;
    }
    result.checks.push({ id: "cast-port", label: "Cast service (TCP 8009)", ok: true, detail: "Port 8009 accepts connections." });

    try {
      const status = await receiverRequest(device.ip, { type: "GET_STATUS" });
      if (!hasAppSnapshot(status)) throw new Error("No complete app status");
      const app = activeApp(status);
      result.state!.nowPlaying = app ? { appId: app.appId, title: nameOf(app) } : null;
      result.state!.volume =
        status.volume && typeof status.volume.level === "number"
          ? { level: Math.round(status.volume.level * 100), muted: Boolean(status.volume.muted) }
          : null;
      result.checks.push({
        id: "cast-protocol",
        label: "Cast protocol",
        ok: true,
        detail: app ? `Receiver answered; ${nameOf(app)} is open.` : "Receiver answered; idle.",
      });
    } catch (error) {
      result.checks.push({
        id: "cast-protocol",
        label: "Cast protocol",
        ok: false,
        detail: `Receiver did not answer a status request: ${(error as Error).message}.`,
        hint: "Reboot the device. If it keeps failing, the receiver firmware may be updating; wait 10 minutes.",
      });
    }

    const eureka = await httpJson(`http://${device.ip}:8008/setup/eureka_info?params=name,build_info,device_info,wifi`);
    if (eureka && eureka.status === 200 && typeof eureka.body === "object" && eureka.body) {
      const info = eureka.body as EurekaInfo;
      // The reply also names the network. Only the strength is kept. Wired devices report 0 or nothing.
      const signal = info.wifi?.signal_level;
      if (typeof signal === "number" && signal < 0 && signal >= -120) result.state!.wifiSignal = Math.round(signal);
      result.info = {
        ...(info.device_info?.model_name ? { model: info.device_info.model_name } : {}),
        ...(info.build_info?.cast_build_revision ? { firmware: info.build_info.cast_build_revision } : {}),
      };
    }
    return result;
  },

  async run(device, actionId, args) {
    switch (actionId) {
      case "stop-casting": {
        const status = await receiverRequest(device.ip, { type: "GET_STATUS" });
        if (!hasAppSnapshot(status)) return { ok: false, message: "Could not verify the active casting session." };
        const app = activeApp(status);
        if (!app?.sessionId) return { ok: true, message: "Nothing is casting." };
        await receiverRequest(device.ip, { type: "STOP", sessionId: app.sessionId });
        // A real Chromecast needs up to three seconds to close an app, and leaves its apps out of the answer meanwhile.
        for (let tries = 0; tries < 8; tries++) {
          const after = await receiverRequest(device.ip, { type: "GET_STATUS" });
          if (hasAppSnapshot(after) && activeApp(after)?.sessionId !== app.sessionId) return { ok: true, message: `Stopped ${app.displayName ?? app.appId}.` };
          await new Promise((r) => setTimeout(r, 500));
        }
        return { ok: false, message: "Stop requested. The receiver has not confirmed the session ended." };
      }
      case "set-volume": {
        const level = Number(args.level);
        if (!Number.isFinite(level) || level < 0 || level > 100) {
          return { ok: false, message: "level must be a number from 0 to 100." };
        }
        await receiverRequest(device.ip, { type: "SET_VOLUME", volume: { level: level / 100 } });
        return { ok: true, message: `Volume set to ${level}.` };
      }
      case "mute":
      case "unmute":
        await receiverRequest(device.ip, { type: "SET_VOLUME", volume: { muted: actionId === "mute" } });
        return { ok: true, message: actionId === "mute" ? "Muted." : "Unmuted." };
      case "launch-app": {
        const appId = (args.appId ?? "").trim();
        if (!/^[A-Za-z0-9]{4,16}$/.test(appId)) return { ok: false, message: "appId must be a Cast app ID like CC1AD845." };
        await receiverRequest(device.ip, { type: "LAUNCH", appId }, 10_000);
        return { ok: true, message: `Launched ${appId}.` };
      }
      case "reboot": {
        try {
          const res = await fetch(`http://${device.ip}:8008/setup/reboot`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ params: "now" }),
            signal: AbortSignal.timeout(4000),
          });
          if (res.ok) return { ok: true, message: "Reboot requested." };
          return {
            ok: false,
            message: `The device refused a remote reboot (HTTP ${res.status}); its firmware locks this. Power-cycle it at the wall or reboot the TV it is plugged into.`,
          };
        } catch (error) {
          return { ok: false, message: `Reboot request failed: ${(error as Error).message}.` };
        }
      }
      default:
        throw new UnknownActionError(actionId);
    }
  },
};
