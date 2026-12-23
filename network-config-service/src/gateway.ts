import { Uplinks } from "./uplinks.js";
import { promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { get } from "node:http";
import { z } from "zod";
import { applyPortsConfig, type ApplyPaths, type CommandRunner } from "./apply.js";
import { generateNetworkdFiles } from "./generators/networkd.js";
import { generateNftablesRuleset } from "./generators/nftables.js";
import { loadPortsConfig, savePortsConfig } from "./store.js";
import { checkPlan, upgrade } from "./plan.js";
import { defaultPortsConfig, networks, PHYSICAL_PORTS, VPN_INTERFACE, type PortsConfig, type ZoneConfig } from "./types.js";
import { ensureVpnKey } from "./vpn.js";

const revision = (config: PortsConfig) => createHash("sha256").update(JSON.stringify(config)).digest("hex");
type Draft = { id: string; actor: string; time: number; base: string; plan: PortsConfig };
type Pending = { id: string; deadline: number; previous: PortsConfig; actor: string; firewallOnly?: boolean; guestsUntouched?: boolean };
type Entry = { actor: string; event: string; time: number; changes: string[] };
export interface GatewayOptions {
  simulation: boolean;
  guestPath: string;
  vpnKeyPath?: string;
  timeoutMs?: number;
}
export async function inventory(simulation: boolean) {
  return Promise.all(
    PHYSICAL_PORTS.map(async ({ portId }) => {
      if (simulation) return { portId, present: true, state: "simulated", mac: "", speed: "" };
      const read = (key: string) =>
        fs
          .readFile("/sys/class/net/" + portId + "/" + key, "utf8")
          .then((t) => t.trim())
          .catch(() => "");
      const [state, mac, speed, rx, tx, droppedIn, droppedOut] = await Promise.all(
        [
          "operstate",
          "address",
          "speed",
          "statistics/rx_bytes",
          "statistics/tx_bytes",
          "statistics/rx_dropped",
          "statistics/tx_dropped",
        ].map(read),
      );
      return {
        portId,
        present: !!mac,
        counters:
          rx && tx ? { rx: Number(rx), tx: Number(tx), drops: Number(droppedIn) + Number(droppedOut) } : null,
        state: state || "missing",
        mac,
        speed: Number(speed) > 0 ? speed : "",
      };
    }),
  );
}
const command = z
  .object({
    action: z.enum(["saveDraft", "deleteDraft", "preview", "apply", "confirm", "revert", "factory"]),
    actor: z.string().min(1).max(200),
    base: z.string(),
    plan: z.unknown().optional(),
    changeId: z.string().optional(),
    draftId: z.guid().optional(),
  })
  .strict();
async function read<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw e;
  }
}
async function write(path: string, data: unknown) {
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path + ".tmp", JSON.stringify(data), { mode: 0o600, flush: true });
  await fs.rename(path + ".tmp", path);
}
// A cold portal loads Node, DHCP and the traffic shaper before opening its
// socket. Restarting it every 13s can prevent a busy appliance from ever
// recovering. Hold the switch firewall until the exact policy is ready.
export async function probePortal(expected: string, socketPath: string, timeoutMs: number) {
  return new Promise<boolean>((resolve) => {
    const req = get({ socketPath, path: "/ready", agent: false }, (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk;
        if (data.length > 4096) {
          finish(false);
          req.destroy();
        }
      });
      res.on("error", () => finish(false));
      res.on("end", () => {
        try {
          const value = JSON.parse(data);
          finish(
            res.statusCode === 200 &&
              value.ready === true &&
              (value.subnets?.join(",") ?? value.subnet) === expected,
          );
        } catch {
          finish(false);
        }
      });
    });
    const timer = setTimeout(() => {
      req.destroy();
      finish(false);
    }, timeoutMs);
    function finish(ok: boolean) {
      clearTimeout(timer);
      resolve(ok);
    }
    req.on("error", () => finish(false));
  });
}

export async function portalReady(expected: string, probe = probePortal) {
  const deadline = performance.now() + 90_000;
  let pause = 250;
  while (performance.now() < deadline) {
    const timeout = Math.min(2500, deadline - performance.now());
    if (await probe(expected, "/run/portal-service/portal.sock", timeout)) {
      if (performance.now() <= deadline) return;
      break;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(pause, remaining)));
    pause = Math.min(2000, pause * 2);
  }
  throw Error("Portal did not confirm the guest policy");
}
export function firstBootPlan(ids: string[], zones: ZoneConfig): PortsConfig {
  const defaults = upgrade(defaultPortsConfig(), zones);
  const present = defaults.ports.filter((p) => ids.includes(p.portId));
  if (present.length < 3 || present[0].portId !== "port1" || present[1].portId !== "port2")
    throw Error("Check the appliance port map. WAN and guest require port1 and port2 on first boot.");
  // Port 5 remains management on larger boards. A three-port unit has no spare IPTV trunk.
  if (!present.some((p) => p.role === "CORPORATE")) {
    const last = present.length - 1;
    const id = present[last].portId;
    present[last] = { ...defaults.ports.find((p) => p.role === "CORPORATE")!, portId: id, interfaceName: id };
  }
  // The last port nothing else needs becomes the on-site management port.
  const spare = present.map((p) => p.role).lastIndexOf("SPARE");
  if (spare >= 0) present[spare] = { ...present[spare], role: "MGMT" };
  const config = { ...defaults, ports: present };
  const issues = checkPlan(config);
  if (issues.length) throw Error(issues.join(" · "));
  return config;
}

/** One line for the review and the history. */
function describePort(p: PortsConfig["ports"][number], was: PortsConfig["ports"][number]) {
  const vlans = p.tags?.filter((t) => !was.tags?.some((o) => isDeepStrictEqual(o, t))).map((t) => "VLAN " + t.id + " " + t.subnet) ?? [];
  const gone = was.tags?.filter((o) => !p.tags?.some((t) => t.id === o.id)).map((t) => "remove VLAN " + t.id) ?? [];
  const pool = !p.tags && !isDeepStrictEqual(p.pool, was.pool) ? (p.pool ? ["DHCP " + p.pool.start + " – " + p.pool.end] : ["DHCP off"]) : [];
  return [
    `${p.portId} · ${was.role} → ${p.role} ${p.subnet || p.staticWan?.address || ""}`.trimEnd(),
    ...vlans, ...gone, ...pool,
    ...(p.uplink ? [`tier ${p.uplink.tier} × ${p.uplink.weight}`, `TCP ${p.uplink.target}:${p.uplink.port}`] : []),
    ...(p.qos ? [`QoS ${p.qos.downKbps} / ${p.qos.upKbps} kbps`, `priority from ${p.qos.priorityKbps}`] : []),
    ...(p.preAuthSites?.length ? ["before sign-in: " + p.preAuthSites.join(", ")] : []),
  ].join(" · ");
}

export class Gateway {
  constructor(
    private paths: ApplyPaths,
    private zones: ZoneConfig,
    private runner: CommandRunner,
    private options: GatewayOptions,
  ) {
    this.uplinks = new Uplinks(runner);
  }
  private uplinks: Uplinks;
  close() {
    this.uplinks.close();
  }
  monitorPeriod() {
    return this.uplinks.snapshot().links.length ? 250 : 2000;
  }
  async monitor() {
    if (this.options.simulation) return;
    const previous = this.uplinks.snapshot().lastChange;
    await this.uplinks.refresh(await loadPortsConfig(this.paths.portsConfigPath));
    const next = this.uplinks.snapshot();
    if (previous !== next.lastChange)
      await this.record(
        "system",
        "WAN paths changed",
        next.links.map((l) => l.id + " · " + (l.active ? "routing" : l.healthy ? "standby" : "down")),
      );
  }
  private get marker() {
    return this.paths.portsConfigPath + ".pending";
  }
  private get draftPath() {
    return this.paths.portsConfigPath + ".draft";
  }
  private get audit() {
    return this.paths.portsConfigPath + ".history";
  }
  private async record(actor: string, event: string, changes: string[] = []) {
    const history = await read<Entry[]>(this.audit, []);
    await write(this.audit, [{ actor, event, time: Date.now(), changes }, ...history.slice(0, 199)]);
  }
  async state() {
    const live = await loadPortsConfig(this.paths.portsConfigPath);
    const ports = await inventory(this.options.simulation);
    const config = upgrade(live, this.zones);
    // New boards can have fewer jacks than the six-slot factory image.
    config.ports = ports
      .filter((p) => p.present)
      .map(
        (p) =>
          config.ports.find((x) => x.portId === p.portId) ?? {
            portId: p.portId,
            interfaceName: p.portId,
            mode: "ACCESS",
            role: "SPARE",
            vlanIds: [],
          },
      );
    const pending = await read<Pending | null>(this.marker, null);
    const draft = await read<Draft | null>(this.draftPath, null);
    const base = revision(live);
    const stale =
      draft &&
      (draft.base !== base ||
        draft.plan.ports.map((p) => p.portId).join() !== config.ports.map((p) => p.portId).join());
    return {
      draft: draft && { ...draft, stale },
      ports,
      config,
      base,
      simulation: this.options.simulation,
      sampledAt: Date.now(),
      uplinks: this.uplinks.snapshot(),
      pending: pending ? { id: pending.id, deadline: pending.deadline, actor: pending.actor } : null,
      legacy: live.version !== 2,
      history: (await read<Entry[]>(this.audit, [])).slice(0, 30),
    };
  }
  /** Same order as portal-service reads them, which confirms the list when it is ready. */
  private guests(c: PortsConfig) {
    if (c.version !== 2) return [this.zones.guestSubnet];
    return networks(c).filter((n) => n.role === "HOTSPOT").map((n) => n.subnet);
  }
  private async protect(c: PortsConfig, previous?: PortsConfig) {
    if (!this.options.simulation)
      await write(this.options.guestPath, {
        active: this.guests(c)[0],
        subnets: this.guests(c),
        headends: c.ports.flatMap((p) =>
          p.role === "IPTV" || p.role === "WAN" || p.role === "CORPORATE"
            ? [p.interfaceName]
            : p.role === "VLAN_TRUNK"
              ? (p.tags?.filter((t) => !t.service).map((t) => t.id) ?? p.vlanIds).map((id) => "vlan" + id)
              : [],
        ),
        protected: [...new Set([...this.guests(c), ...(previous ? this.guests(previous) : [])])],
      });
  }
  private async install(next: PortsConfig, old: PortsConfig, firewallOnly = false, guestsUntouched = false) {
    // nft replaces our tables in one transaction. A rule change has no reason
    // to interrupt guest DHCP, rebuild shapers or restart the portal.
    if (firewallOnly) {
      await applyPortsConfig(next, this.zones, this.runner, this.paths, "firewall");
      return;
    }
    // The VPN device keeps its old peers until it is made again.
    const vpnMoved = !isDeepStrictEqual(next.vpn, old.vpn);
    if (next.vpn && !this.options.simulation) await ensureVpnKey(this.options.vpnKeyPath);
    const dropVpn = async () => {
      if (!vpnMoved || this.options.simulation) return;
      const there = await fs.access("/sys/class/net/" + VPN_INTERFACE).then(() => true, () => false);
      if (there) await this.runner.run("networkctl", ["delete", VPN_INTERFACE]);
    };
    // Routes, NAT and VPN leave guests signed in: no portal restart, no traffic hold.
    if (guestsUntouched) {
      await dropVpn();
      await applyPortsConfig(next, this.zones, this.runner, this.paths);
      await this.monitor();
      return;
    }
    await this.protect(next, old);
    // During reassignment never carry an old portal ACL over to a new set of interfaces.
    if (!this.options.simulation) {
      const guard = this.paths.nftablesConfPath + ".switch";
      await fs.writeFile(
        guard,
        'table inet hotelgw_switch {}\ndelete table inet hotelgw_switch\ntable inet hotelgw_switch {\n chain forward { type filter hook forward priority -60; policy accept; iifname { "port*", "vlan*" } drop; }\n}\n',
      );
      await this.runner.run("nft", ["-f", guard]);
    }
    await dropVpn();
    await applyPortsConfig(next, this.zones, this.runner, this.paths);
    if (!this.options.simulation) {
      const tags = (c: PortsConfig) =>
        c.ports.flatMap((p) =>
          p.role === "VLAN_TRUNK" ? p.vlanIds.map((id) => [id, p.portId] as const) : [],
        );
      const attached = new Map(tags(next));
      for (const [id, parent] of tags(old))
        if (attached.get(id) !== parent) {
          try {
            await fs.access("/sys/class/net/vlan" + id);
          } catch {
            continue;
          }
          await this.runner.run("networkctl", ["delete", "vlan" + id]);
        }
      const links = (await inventory(false)).filter((p) => p.present).map((p) => p.portId);
      if (links.length) await this.runner.run("networkctl", ["reconfigure", ...links]);
      for (const oldGuest of old.ports.filter((p) => p.role === "HOTSPOT").map((p) => p.interfaceName))
        if (
          oldGuest &&
          /^port[1-6]$/.test(oldGuest) &&
          !next.ports.some((p) => p.role === "HOTSPOT" && p.interfaceName === oldGuest)
        ) {
          // Release the portal's old traffic shaper when its port moves.
          for (const q of ["ingress", "root"])
            await this.runner.run("tc", ["qdisc", "del", "dev", oldGuest, q]).catch(() => {});
        }
      await this.runner.run("systemctl", ["restart", "portal-service.service"]);
      await portalReady(this.guests(next).join(","));
      await this.monitor();
      await this.runner.run("nft", ["delete", "table", "inet", "hotelgw_switch"]);
    }
  }
  async recover(atStartup = false) {
    const pending = await read<Pending | null>(this.marker, null);
    if (!pending || (!atStartup && pending.deadline > Date.now())) return;
    if (atStartup) {
      await savePortsConfig(pending.previous, this.paths.portsConfigPath);
      if (!this.options.simulation) {
        // Start networkd with the known-good config. After listen, finish the portal
        // restart and remove the temporary traffic hold before clearing this marker.
        await write(this.marker, { ...pending, deadline: 0 });
        return;
      }
      await this.record("system", "Restored after restart", [pending.id]);
      await fs.unlink(this.marker);
    } else await this.revert(pending, "system", "Confirmation timed out");
  }
  async startup() {
    await this.recover(true);
    if (!this.options.simulation) {
      // Only initialise an empty disk. Never renumber an existing site's roles on reboot.
      const file = this.paths.portsConfigPath;
      const fresh = await fs.stat(file).then(
        () => false,
        (e) => {
          if (e.code === "ENOENT") return true;
          throw e;
        },
      );
      if (fresh) {
        await this.runner.run("udevadm", ["settle", "--timeout=15"]);
        const ids = (await inventory(false)).filter((p) => p.present).map((p) => p.portId);
        if (ids.length >= 3) await savePortsConfig(firstBootPlan(ids, this.zones), file);
      }
    }
    await this.protect(await loadPortsConfig(this.paths.portsConfigPath));
  }
  private async revert(p: Pending, actor: string, reason: string) {
    const current = await loadPortsConfig(this.paths.portsConfigPath);
    await this.install(p.previous, current, p.firewallOnly, p.guestsUntouched);
    await this.protect(p.previous);
    await this.record(actor, reason, [p.id]);
    await fs.unlink(this.marker);
  }
  async run(raw: unknown) {
    const parsed = command.safeParse(raw);
    if (!parsed.success) return { status: 400, body: { message: "Invalid change request" } };
    const { actor, action, plan, base, changeId } = parsed.data;
    const error = (message: string, status = 409) => ({ status, body: { message } });
    await this.recover();
    const current = await this.state();
    if (current.base !== base) return error("The configuration changed. Reload before editing.");
    const pending = await read<Pending | null>(this.marker, null);
    if (action === "confirm" || action === "revert") {
      if (
        action === "confirm" &&
        current.config.ports.map((p) => p.portId).join() !==
          (await loadPortsConfig(this.paths.portsConfigPath)).ports.map((p) => p.portId).join()
      )
        return error("Port inventory changed. Revert and check connections.");
      if (!pending || changeId !== pending.id) return error("This change is no longer pending.");
      if (action === "revert") await this.revert(pending, actor, "Reverted");
      else {
        if (
          !this.options.simulation &&
          current.config.ports.some((p) => p.uplink) &&
          (this.uplinks.snapshot().error || !this.uplinks.snapshot().links.some((l) => l.active))
        )
          return error("Wait for a healthy uplink or revert the trial.");
        if (pending.deadline <= Date.now()) return error("Confirmation window expired.");
        await this.protect(current.config);
        await this.record(actor, "Confirmed", [pending.id]);
        await fs.unlink(this.marker);
        // A saved draft stays available through a revert or timeout.
        if (current.draft && revision(current.draft.plan) === base)
          await fs.unlink(this.draftPath).catch((err) => console.error("Draft cleanup failed", err));
      }
      return { status: 200, body: await this.state() };
    }
    if (pending) return error("Confirm or revert the pending change first.");
    if (action === "saveDraft" || action === "deleteDraft") {
      if (current.draft?.id !== parsed.data.draftId)
        return error("Another administrator changed the draft. Reload before saving.");
      if (action === "deleteDraft") {
        if (!current.draft) return error("There is no saved draft.");
        await fs.unlink(this.draftPath);
        await this.record(actor, "Draft deleted", [current.draft.id]);
        return { status: 200, body: await this.state() };
      }
    }
    const next = action === "factory"
      ? firstBootPlan(current.config.ports.map((p) => p.portId), this.zones)
      : (plan as PortsConfig);
    const issues = checkPlan(next);
    if (issues.length) return error(issues.join(" · "), 400);
    if (next.ports.map((p) => p.portId).join() !== current.config.ports.map((p) => p.portId).join())
      return error("Physical port inventory changed. Reload the port list.");
    const changes = next.ports.flatMap((p, i) =>
      isDeepStrictEqual(p, current.config.ports[i]) ? [] : [describePort(p, current.config.ports[i])],
    );
    const named = { routes: "Static routes", rules: "Policies", addressLists: "Address lists", nat: "Source addresses", steering: "Line rules" };
    for (const [key, name] of Object.entries(named) as [keyof typeof named, string][])
      if (!isDeepStrictEqual(next[key] ?? [], current.config[key] ?? [])) changes.push(name + " · " + (next[key]?.length ?? 0));
    if (!isDeepStrictEqual(next.vpn, current.config.vpn))
      changes.push(next.vpn ? `VPN · ${next.vpn.staff.length} staff, ${next.vpn.sites.length} hotels` : "VPN · off");
    if (!isDeepStrictEqual(next.forwards ?? [], current.config.forwards ?? []))
      changes.push(
        "Port forwarding · " +
          (next.forwards?.map((f) => f.protocol + " " + f.port + " → " + f.to + ":" + f.toPort + (f.sources ? "" : " (open to the whole internet)")).join(", ") || "none"),
      );
    if (!isDeepStrictEqual(next.guestDns, current.config.guestDns))
      changes.push(
        "Guest DNS · " +
          (next.guestDns?.servers?.join(", ") || "internet line's servers") +
          " · " +
          (next.guestDns?.names?.length ?? 0) +
          (next.guestDns?.names?.length === 1 ? " hotel name" : " hotel names"),
      );
    if (current.legacy) changes.push("Upgrade legacy settings · WAN SSH closed · access ports untagged");
    if (!changes.length) return error("There are no changes to apply.", 400);
    if (action === "saveDraft") {
      const draft: Draft = { id: randomUUID(), actor, time: Date.now(), base, plan: next };
      await write(this.draftPath, draft);
      await this.record(actor, "Draft saved", [draft.id, ...changes]);
      return { status: 200, body: await this.state() };
    }
    if (action === "preview") {
      const files = generateNetworkdFiles(next, this.zones);
      return { status: 200, body: { changes, files, firewall: generateNftablesRuleset(next, this.zones) } };
    }
    const previous = await loadPortsConfig(this.paths.portsConfigPath);
    // Record the scope before any side effects. A full installation may fail
    // before the new ports file is written, so never infer scope during recovery.
    const guestsUntouched = previous.version === 2 && next.version === 2 &&
      isDeepStrictEqual(previous.ports, next.ports) && isDeepStrictEqual(previous.guestDns, next.guestDns);
    const marker = {
      guestsUntouched,
      firewallOnly: guestsUntouched && isDeepStrictEqual(generateNetworkdFiles(previous, this.zones), generateNetworkdFiles(next, this.zones)),
      id: randomUUID(),
      actor,
      previous,
      deadline: Date.now() + (this.options.timeoutMs ?? 120000),
    };
    await this.record(actor, "Apply requested", [marker.id, ...changes]);
    await write(this.marker, marker);
    try {
      await this.install(next, previous, marker.firewallOnly, marker.guestsUntouched);
      marker.deadline = Date.now() + (this.options.timeoutMs ?? 120000);
      await write(this.marker, marker);
      return { status: 200, body: await this.state() };
    } catch {
      try {
        await this.revert(marker, actor, "Apply failed · restored");
      } catch {
        await write(this.marker, { ...marker, deadline: 0 });
        return error("Restore incomplete. Automatic retry active. Check the appliance console.", 503);
      }
      return error("Apply failed. Previous configuration restored.", 500);
    }
  }
}
