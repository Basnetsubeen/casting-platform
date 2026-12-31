import { promises as fs } from "node:fs";
import path from "node:path";
import { uptime } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { buildApp } from "./app.js";
import { Button, HOLDING } from "./button.js";
import { Inside } from "./inside.js";
import { connect, resolve } from "./internet.js";
import type { Pair, Update } from "./health.js";
import { StatusLight, frames } from "./lights.js";
import { Monitor } from "./monitor.js";
import { buildPage } from "./page.js";
import { ask } from "./request.js";
import { SystemCommandRunner } from "./runner.js";

const socketPath = process.env.DEVICE_STATUS_SOCKET_PATH ?? "/tmp/device-status/status.sock";
const gatewaySocket = process.env.NETWORK_CONFIG_SOCKET_PATH ?? "/run/network-config-service/network-config.sock";
const securitySocket = process.env.SECURITY_SERVICE_SOCKET_PATH ?? "/run/security-service/security.sock";
const pairSocket = process.env.HOTEL_PAIR_SOCKET_PATH ?? "/run/hotel-pair/pair.sock";
const updateSocket = process.env.HOTEL_UPDATE_SOCKET_PATH ?? "/run/hotel-update/update.sock";
// "/" on the appliance. Development points it at a folder with the same layout.
const root = process.env.DEVICE_STATUS_ROOT ?? "/";
const pagePort = Number(process.env.DEVICE_STATUS_PAGE_PORT) || 0;
const tcpPort = Number(process.env.DEVICE_STATUS_TCP_PORT) || 0;

const light = new StatusLight(path.join(root, "sys/class/leds"));

async function main() {
  // systemd runs this once the service has stopped: an old green light would be a lie.
  if (process.argv[2] === "stopped") {
    const { stdout } = await new SystemCommandRunner().run("systemctl", ["is-system-running"]);
    if (await light.find()) await light.paint(stdout.toString().trim() === "stopping" ? "white" : "amber");
    return;
  }

  const monitor = new Monitor({ root, stateDir: process.env.DEVICE_STATUS_STATE_DIR ?? "/var/lib/device-status", now: Date.now, runner: new SystemCommandRunner(), connect, resolve,
    gateway: (body) => ask(gatewaySocket, body ? "POST" : "GET", "/gateway", body, body ? 190_000 : 8000),
    inspection: async () => (await ask(securitySocket, "GET", "/status")).body as { state: string; infected: number },
    pair: async () => (await ask(pairSocket, "GET", "/status", undefined, 1500)).body as Pair,
    update: async () => (await ask(updateSocket, "GET", "/status", undefined, 1500)).body as Update });
  const update = (method: string, at: string, body?: unknown) => ask(updateSocket, method, at, body);

  const inside = new Inside(new SystemCommandRunner(), Date.now, uptime, (text) => monitor.note(text));
  const app = buildApp(monitor, update, inside);
  await fs.mkdir(path.dirname(socketPath), { recursive: true });
  await fs.rm(socketPath, { force: true });
  await app.listen({ path: socketPath });
  await fs.chmod(socketPath, 0o600);
  const others: ReturnType<typeof buildApp>[] = [];
  if (tcpPort) { const tcp = buildApp(monitor, update, inside); await tcp.listen({ port: tcpPort, host: "127.0.0.1" }); others.push(tcp); }
  if (pagePort) {
    const page = buildPage(monitor);
    // The light and the console port must keep working if something else took the page's port.
    await page.listen({ port: pagePort, host: "0.0.0.0" }).then(() => others.push(page), (e: Error) => console.error("device-status: no status page: " + e.message));
  }

  const failed = (error: unknown) => console.error("device-status: " + (error as Error).message);
  let running = true;
  const watch = (async () => {
    await monitor.start().catch(failed);
    while (running) { await sleep(10_000, undefined, { ref: false }); if (running) await monitor.tick().catch(failed); }
  })();
  const button = new Button({ root, now: Date.now, restart: () => monitor.restart("reset button").catch(failed), factory: () => monitor.factoryReset().catch(failed) });
  const blink = (async () => {
    for (let looked = 0; running;) {
      if (Date.now() - looked > 5000) { monitor.lightFitted = await light.find(); looked = Date.now(); }
      const held = button.showing();
      pattern: for (const [colour, ms] of held ? HOLDING[held] : frames(monitor.state())) {
        await light.paint(colour);
        for (let left = ms; left > 0; left -= 100) {
          await sleep(Math.min(left, 100));
          await button.poll().catch(failed);
          // Answer a press at once, in the middle of any blink.
          if (button.showing() !== held) break pattern;
        }
      }
    }
  })();
  const stop = async () => {
    running = false;
    // First, and without asking systemd whether the whole device stops: a busy shutdown may not leave time for the answer.
    await monitor.goodbye().catch(failed);
    await Promise.all([app.close(), ...others.map((o) => o.close())]); await blink; process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  await Promise.all([watch, blink]);
}

main().catch((error) => { console.error(error); process.exit(1); });
