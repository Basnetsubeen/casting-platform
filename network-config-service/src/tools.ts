import { spawn } from "node:child_process";
import { Resolver } from "node:dns/promises";
import { z } from "zod";
import type { CommandRunner } from "./apply.js";
import { host } from "./plan.js";

const ours = /^(port[1-6]|vlan\d{1,4})$/;
const neighbour = z.array(z.object({ dst: z.string(), dev: z.string(), lladdr: z.string().optional(), state: z.array(z.string()).default([]) }));
const route = z.array(z.object({ dst: z.string(), dev: z.string().optional(), gateway: z.string().optional(), metric: z.number().default(0) }));

/** Who the gateway has heard from, and where it sends traffic. Docker's own networks are left out. */
export async function tables(runner: CommandRunner) {
  const ip = async (what: string) => JSON.parse((await runner.run("ip", ["-j", "-4", what, "show"])).stdout || "[]") as unknown;
  const [heard, routes] = await Promise.all([ip("neigh"), ip("route")]);
  return {
    neighbours: neighbour.parse(heard)
      .filter((n) => ours.test(n.dev) && n.lladdr && !n.state.includes("FAILED"))
      .map((n) => ({ address: n.dst, mac: n.lladdr!, port: n.dev, active: n.state.includes("REACHABLE") })),
    routes: route.parse(routes)
      .filter((r) => r.dev && ours.test(r.dev))
      .map((r) => ({ destination: r.dst, gateway: r.gateway ?? null, port: r.dev!, metric: r.metric })),
  };
}

export const lookupSchema = z.object({ name: host }).strict();
export const systemResolve = (name: string) => new Resolver({ timeout: 2000, tries: 2 }).resolve4(name);
export async function lookup(name: string, resolve: (name: string) => Promise<string[]>) {
  const start = performance.now();
  const addresses = await resolve(name).catch(() => []);
  return { name, addresses: addresses.slice(0, 16), ms: Math.round(performance.now() - start) };
}

export const captureSchema = z.object({
  portId: z.enum(["port1", "port2", "port3", "port4", "port5", "port6"]),
  seconds: z.number().int().min(1).max(60),
  address: z.ipv4().optional(),
}).strict();

/**
 * 54 bytes hold the Ethernet, IP and TCP headers. For UDP that leaves 12 bytes, which is a DNS header without the name.
 * So no page, name or password is recorded.
 * 20,000 packets of that size stay under 2 MB.
 */
export function capture(command: string, { portId, seconds, address }: z.infer<typeof captureSchema>) {
  return new Promise<Buffer>((resolve, reject) => {
    const args = ["-i", portId, "-n", "-p", "-s", "54", "-c", "20000", "-U", "-w", "-", address ? `(host ${address} and not port 22) or (vlan and host ${address})` : "not port 22"];
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
    const parts: Buffer[] = [];
    let stopped = false;
    const stop = setTimeout(() => { stopped = true; child.kill("SIGINT"); }, seconds * 1000);
    const force = setTimeout(() => child.kill("SIGKILL"), seconds * 1000 + 3000);
    child.stdout.on("data", (part: Buffer) => parts.push(part));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(stop);
      clearTimeout(force);
      if (code === 0 || stopped) resolve(Buffer.concat(parts));
      else reject(Error("capture exited with " + code));
    });
  });
}
