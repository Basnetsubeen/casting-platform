import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { Inside } from "../src/inside.js";
import { Refused, type Monitor } from "../src/monitor.js";
import type { CommandRunner } from "../src/runner.js";

let now: number, ran: string[], unit: string, notes: string[], inside: Inside, docker: boolean;
const id = (c: string) => c.repeat(64);
const answer = (stdout = "", code = 0) => ({ code, stdout: Buffer.from(stdout), stderr: "", timedOut: false, missing: false });
const runner: CommandRunner = { run: async (cmd, args) => {
  const line = [cmd, ...args].join(" ");
  ran.push(line);
  if (cmd === "docker" && !docker) return answer("", 1);
  if (line.startsWith("docker ps")) return answer(`${id("a")}\n${id("b")}\n${id("c")}\n`);
  if (line.startsWith("docker inspect")) return answer(`${id("a")}\t/casting-platform_backend_1\tbackend\trunning\t2026-12-31T09:00:00.5Z\t2\n${id("b")}\t/casting-platform_db_1\tdb\texited\t2026-12-31T08:00:00Z\t0\n${id("c")}\t/hotel-addon-till\t\trunning\t2026-12-31T09:59:00Z\t0\n`);
  if (line.startsWith("docker logs")) return { ...answer("2026-12-31T10:00:02.5Z second\n"), stderr: "2026-12-31T10:00:01.5Z \u001b[31mfirst\u001b[0m\u0007\n" };
  if (cmd === "systemctl" && args[0] === "show") return answer(args.filter((a) => a.endsWith(".service")).map((u) =>
    u === "frr.service" ? "LoadState=not-found\nActiveState=inactive\nNRestarts=0\nActiveEnterTimestampMonotonic=0\nMemoryCurrent=[not set]"
      : `LoadState=loaded\nActiveState=${unit}\nNRestarts=1\nActiveEnterTimestampMonotonic=40000000\nMemoryCurrent=52428800`).join("\n\n"));
  if (cmd === "journalctl") return answer("2026-12-31T10:00:00+0000 hotel node[7]: " + "x".repeat(900) + "\n");
  if (cmd === "top") return answer("top - x\n  PID USER PR NI VIRT RES SHR S %CPU %MEM TIME+ COMMAND\n 7 root 20 0 1 1 1 S 99.0 1.0 0:01 node\n\ntop - x\n  PID USER PR NI VIRT RES SHR S %CPU %MEM TIME+ COMMAND\n 7 root 20 0 1 1 1 S 12.5 1.0 0:01 node\n 8 root 20 0 1 1 1 S 50.0 1.0 0:01 node\n");
  if (cmd === "ps") return answer(` 7 51200 60 portal-service.service node\n 8 1024 3600 docker-${id("a")}.scope node\n 9 0 9 - kworker/0:1 x\n`);
  if (cmd === "df") return answer("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda2 1000000 500000 500000 50% /\n/dev/sda3 4000000 1000000 3000000 25% /srv\n/dev/sda3 4000000 1000000 3000000 25% /srv/casting\n");
  return answer();
} };
beforeEach(() => { now = Date.parse("2026-12-31T10:00:00Z"); ran = []; unit = "active"; notes = []; docker = true; inside = new Inside(runner, () => now, () => 100, (t) => notes.push(t)); });

describe("what runs inside the device", () => {
  it("lists services and containers with their state", async () => {
    const all = await inside.services();
    expect(all.find((s) => s.id === "portal-service")).toEqual({ id: "portal-service", name: "Guest Wi-Fi", state: "running", seconds: 60, restarts: 1, memoryMb: 50, restart: true });
    expect(all.find((s) => s.id === "backend")).toMatchObject({ state: "running", seconds: 3600, restarts: 2, restart: true });
    expect(all.find((s) => s.id === "db")).toMatchObject({ state: "stopped", seconds: null, restart: false });
    expect(all.some((s) => s.id === "frr")).toBe(false);
    docker = false;
    expect((await inside.services()).find((s) => s.id === "backend")).toMatchObject({ state: "unknown", seconds: null });
  });
  it("names the owner of each process, busiest first, and never shows how it was started", async () => {
    const { processes, system } = await inside.processes();
    expect(processes).toEqual([
      { pid: 8, name: "node", owner: "backend", cpu: 50, memoryMb: 1, seconds: 3600 }, { pid: 7, name: "node", owner: "portal-service", cpu: 12.5, memoryMb: 50, seconds: 60 },
      { pid: 9, name: "kworker/0:1 x", owner: null, cpu: 0, memoryMb: 0, seconds: 9 }]);
    expect(system.disks).toEqual([{ place: "/", usedPercent: 50, freeGb: 0.5 }, { place: "/srv", usedPercent: 25, freeGb: 2.9 }]);
    expect(ran.find((r) => r.startsWith("ps"))).not.toMatch(/args|cmd/);
  });
  it("reads logs of known services only, as plain text in order", async () => {
    expect(await inside.logs({ service: "backend", lines: 50 })).toEqual(["2026-12-31T10:00:01.5Z first", "2026-12-31T10:00:02.5Z second"]);
    expect(ran.at(-1)).toBe(`docker logs --timestamps --tail 50 ${id("a")}`);
    const [long] = await inside.logs({ service: "portal-service", lines: 10, errors: true });
    expect(long.length).toBeLessThanOrEqual(601);
    expect(ran.at(-1)).toBe("journalctl --no-pager -q -o short-iso -n 10 -p err -u portal-service.service");
    await inside.logs({ service: "kernel", lines: 10 });
    expect(ran.at(-1)).toBe("journalctl --no-pager -q -o short-iso -n 10 -k");
    await expect(inside.logs({ service: "constructor", lines: 10 })).rejects.toThrow(Refused);
    docker = false;
    await expect(inside.logs({ service: "backend", lines: 10 })).rejects.toThrow("can’t be read");
  });
  it("restarts what is safe to restart, not too often", async () => {
    await inside.restart("portal-service");
    expect(ran.at(-1)).toBe("systemctl restart --no-block portal-service.service");
    expect(notes).toEqual(["Restarted Guest Wi-Fi from the staff console"]);
    await expect(inside.restart("portal-service")).rejects.toThrow("less than a minute ago");
    for (let i = 0; i < 4; i++) { now += 61_000; await inside.restart("portal-service"); }
    now += 61_000;
    await expect(inside.restart("portal-service")).rejects.toThrow("five times");
    now += 3_600_000;
    await inside.restart("portal-service");
    await inside.restart("backend");
    expect(ran.at(-1)).toBe(`docker restart --time 10 ${id("a")}`);
  });
  it("leaves the network, the firewall, the database and anything that is off alone", async () => {
    for (const part of ["nftables", "systemd-networkd", "network-config-service", "db", "docker", "nothing"]) await expect(inside.restart(part)).rejects.toThrow(Refused);
    unit = "inactive";
    await expect(inside.restart("portal-service")).rejects.toThrow("is off");
    unit = "failed";
    await inside.restart("portal-service");
    expect(ran.filter((r) => /restart/.test(r))).toEqual(["systemctl restart --no-block portal-service.service"]);
  });
  it("checks what the socket is asked", async () => {
    const app = buildApp({} as Monitor, undefined, inside);
    expect((await app.inject("/logs?service=portal-service")).json().lines).toHaveLength(1);
    expect(ran.at(-1)).toContain("-n 100 ");
    for (const url of ["/logs", "/logs?service=backend&lines=99999", "/logs?service=backend&lines=-1", "/logs?service=backend&since=x"]) expect((await app.inject(url)).statusCode, url).toBe(400);
    expect((await app.inject({ method: "POST", url: "/services/nftables/restart" })).statusCode).toBe(409);
    await app.close();
  });
});
