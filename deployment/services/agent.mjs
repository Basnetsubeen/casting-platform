// One unprivileged supervisor per image. No caller-supplied command, path, URL or arguments.
import { createServer, get } from "node:http";
import { randomBytes } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  unlinkSync,
  cpSync,
  readdirSync,
  chmodSync,
  renameSync,
} from "node:fs";
import { promisify } from "node:util";
const run = promisify(execFile);
const service = process.env.SERVICE;
const socketPath = "/control/service.sock";
function local(path, socketPath) {
  return new Promise((resolve, reject) => {
    const req = get({ socketPath, path, timeout: 3000 }, (r) => {
      let body = "";
      r.on("data", (b) => (body += b));
      r.on("end", () => (r.statusCode === 200 ? resolve(body) : reject(Error("Unavailable"))));
    });
    req.on("timeout", () => req.destroy(Error("Timeout"))).on("error", reject);
  });
}
if (process.argv[2] === "check") {
  const status = JSON.parse(await local("/", socketPath));
  process.exit(["stopped", "healthy"].includes(status.state) ? 0 : 1);
}
process.umask(0o077);
const write = (path, value) => writeFileSync(path, value, { mode: 0o600, flush: true });
function secret(id) {
  const path = "/state/" + id;
  if (!existsSync(path)) write(path, randomBytes(24).toString("hex"));
  const key = readFileSync(path, "utf8").trim();
  if (!/^[0-9a-f]{48}$/.test(key)) throw Error("Invalid service key");
  return key;
}
function configure() {
  if (service === "pms")
    return {
      cmd: ["node", "/pms/dist/index.js"],
      probe: async () => {
        const status = JSON.parse(await local("/status", "/control/pms.sock"));
        return status.adapter === "none"
          ? "No adapter configured"
          : status.state === "connected"
            ? "Adapter connected"
            : "Check adapter";
      },
    };
  if (service === "radius") {
    const dir = "/tmp/radius";
    cpSync("/etc/freeradius/3.0", dir, { recursive: true, verbatimSymlinks: true });
    // Avoid vendor sample clients, allow a site-owned NAS file separately from the loopback probe.
    write("/tmp/status.request", "Message-Authenticator = 0x00\n");
    const nas = "/etc/site/clients.conf";
    write(
      dir + "/clients.conf",
      "client check {\n ipaddr = 127.0.0.1\n secret = " +
        secret("radius.key") +
        "\n require_message_authenticator = yes\n}\n" +
        (existsSync(nas) ? "$INCLUDE " + nas + "\n" : ""),
    );
    write(
      dir + "/mods-config/files/authorize",
      existsSync("/etc/site/authorize") ? readFileSync("/etc/site/authorize") : "# No accounts provisioned\n",
    );
    // Only local file authentication. Never enable stock users, EAP test certificates or proxy realms.
    for (const section of ["mods-enabled", "sites-enabled"]) {
      for (const file of readdirSync(dir + "/" + section)) {
        if (section === "mods-enabled" && ["pap", "files", "always"].includes(file)) continue;
        unlinkSync(dir + "/" + section + "/" + file);
      }
    }
    write(
      dir + "/sites-enabled/hotel",
      `server hotel {
      listen {
        type = auth
        ipaddr = 0.0.0.0
        port = 1812
      }
      authorize {
        files
        pap
      }
      authenticate {
        Auth-Type PAP {
          pap
        }
      }
      Status-Server {
        ok
      }
    }
    `,
    );
    const conf = dir + "/radiusd.conf";
    write(
      conf,
      readFileSync(conf, "utf8")
        .replace(/^\s*(user|group)\s*=.*$/gm, "")
        .replace(/^run_dir\s*=.*$/m, "run_dir = /tmp")
        .replace(/^logdir\s*=.*$/m, "logdir = /tmp"),
    );
    return {
      cmd: ["freeradius", "-f", "-l", "stdout", "-d", dir],
      probe: async () => {
        const { stdout } = await run(
          "radclient",
          [
            "-f",
            "/tmp/status.request",
            "-S",
            "/state/radius.key",
            "-r",
            "2",
            "-t",
            "3",
            "127.0.0.1:1812",
            "status",
          ],
          { timeout: 9000, killSignal: "SIGKILL" },
        );
        if (!stdout.includes("Access-Accept")) throw Error("Status");
        return "Status-Server accepted";
      },
    };
  }
  if (service === "snmp") {
    const auth = secret("snmp.auth"),
      privacy = secret("snmp.privacy");
    const user = "hotelMonitor";
    write(
      "/tmp/agent.conf",
      "agentAddress udp:1161\ncreateUser " +
        user +
        " SHA-256 " +
        auth +
        " AES " +
        privacy +
        "\nrouser " +
        user +
        " priv .1.3.6.1.2.1.1\nsysLocation Service container\n",
    );
    write(
      "/tmp/snmp.conf",
      "defVersion 3\ndefSecurityLevel authPriv\ndefSecurityName " +
        user +
        "\ndefAuthType SHA-256\ndefPrivType AES\ndefAuthPassphrase " +
        auth +
        "\ndefPrivPassphrase " +
        privacy +
        "\n",
    );
    return {
      cmd: ["snmpd", "-f", "-Lo", "-C", "-c", "/tmp/agent.conf", "-p", "/tmp/snmp.pid"],
      probe: async () => {
        const { stdout } = await run(
          "snmpget",
          ["-Oqv", "-r", "1", "-t", "2", "127.0.0.1:1161", ".1.3.6.1.2.1.1.3.0"],
          { timeout: 7500, killSignal: "SIGKILL" },
        );
        if (!stdout.trim() || stdout.includes("No Such")) throw Error("Uptime");
        return "SNMPv3 uptime received";
      },
    };
  }
  throw Error("Unsupported service");
}
const { cmd, probe } = configure();
const desired = "/state/desired";
let enabled = existsSync(desired) ? readFileSync(desired, "utf8") === "running" : true;
let proc,
  timer,
  busy = false,
  closing = false,
  checking = false,
  failures = 0,
  starts = 0,
  since = null,
  checked = null;
let state = "stopped",
  detail = "Stopped by administrator";
const attempts = [];
function report() {
  return { service, state, detail, starts, since, checked, enabled };
}
function log(event) {
  console.log(JSON.stringify({ service, event, at: new Date().toISOString() }));
}
async function check() {
  if (!proc || checking || busy) return;
  // RADIUS and SNMPv3 each launch a separate client. Skip one tick only
  // after success. Keep the normal retry cadence for degraded services.
  if ((service === "snmp" || service === "radius") && state === "healthy" && checked &&
      Date.now() - Date.parse(checked) < 12000) return;
  checking = true;
  const target = proc;
  try {
    const text = await probe();
    if (target === proc && !busy) {
      state = "healthy";
      detail = text;
      failures = 0;
      checked = new Date().toISOString();
    }
  } catch {
    if (target === proc && !busy) {
      checked = new Date().toISOString();
      // A cold PMS process can spend more than three probe cycles loading on
      // a CPU-limited appliance. It still has to prove readiness before use.
      if (state === "starting" && Date.now() - Date.parse(since) < 300000) return;
      state = "degraded";
      detail = "Protocol probe failed";
      if (++failures >= 3) {
        log("probe_failure");
        target.kill("SIGTERM");
        setTimeout(() => {
          if (proc === target) target.kill("SIGKILL");
        }, 5000).unref();
      }
    }
  } finally {
    checking = false;
  }
}
function start() {
  clearTimeout(timer);
  if (proc || closing || !enabled) return;
  while (attempts.length && attempts[0] < Date.now() - 300000) attempts.shift();
  if (attempts.length >= 4) {
    state = "failed";
    detail = "Recovery paused after four starts in five minutes";
    log("paused");
    return;
  }
  attempts.push(Date.now());
  since = new Date().toISOString();
  checked = null;
  starts++;
  failures = 0;
  state = "starting";
  detail = "Waiting for protocol probe";
  log("start");
  const child = (proc = spawn(cmd[0], cmd.slice(1), { stdio: "ignore" }));
  child.once("error", () => log("spawn_failed"));
  child.once("close", () => {
    if (proc !== child) return;
    proc = undefined;
    since = null;
    if (!busy && enabled && !closing) {
      state = "degraded";
      detail = "Exited unexpectedly · retry pending";
      log("unexpected_exit");
      timer = setTimeout(start, Math.min(30000, 1000 * 2 ** attempts.length));
    }
  });
  setTimeout(check, 1800).unref();
}
async function stop() {
  clearTimeout(timer);
  if (proc) {
    const target = proc;
    await new Promise((resolve) => {
      const force = setTimeout(() => target.kill("SIGKILL"), 5000);
      target.once("close", () => {
        clearTimeout(force);
        resolve();
      });
      target.kill("SIGTERM");
    });
  }
  state = "stopped";
  checked = null;
  detail = "Stopped by administrator";
  log("stop");
}
const server = createServer({ maxHeaderSize: 2048, requestTimeout: 5000 }, async (req, res) => {
  const send = (code) => {
    res.writeHead(code, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(report()));
  };
  if (req.method === "GET" && req.url === "/") return send(200);
  if (req.method !== "POST" || !["/start", "/stop", "/restart"].includes(req.url)) return send(400);
  if (closing || busy) return send(409);
  busy = true;
  try {
    const next = req.url !== "/stop";
    write(desired + ".new", next ? "running" : "stopped");
    renameSync(desired + ".new", desired);
    enabled = next;
    log(req.url.slice(1) + "_requested");
    if (req.url !== "/start") await stop();
    if (enabled && !proc) {
      attempts.length = 0;
      start();
    }
    send(200);
  } catch {
    send(503);
  } finally {
    busy = false;
  }
});
if (existsSync(socketPath)) unlinkSync(socketPath);
server.listen(socketPath, () => {
  chmodSync(socketPath, 0o600);
  start();
});
// Keep the Docker probe cheap on embedded systems. A wedged supervisor
// cannot refresh this file. Expire stale positive protocol results too.
function heartbeat() {
  const fresh = state === "healthy" && checked && Date.now() - Date.parse(checked) < 35000;
  const path = "/tmp/.service-ready";
  if (fresh || (state === "stopped" && !enabled)) write(path, "ready");
  else if (existsSync(path)) unlinkSync(path);
}
setInterval(heartbeat, 3000);
setInterval(check, 10000);
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, async () => {
    closing = true;
    server.close();
    await stop();
    process.exit(0);
  });
