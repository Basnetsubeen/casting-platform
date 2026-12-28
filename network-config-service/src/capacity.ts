import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Budget one KiB per flow for planning. Actual kernel accounting depends on
// extensions. Limit the estimated footprint and hash chain length separately.
// Never automatically exceed the HA exporter's table scan ceiling.
export function capacityTarget(current: number, buckets: number, totalKiB: number, availableKiB: number) {
  if (![current,buckets,totalKiB,availableKiB].every(n => Number.isSafeInteger(n) && n > 0) ||
      availableKiB > totalKiB) return current;
  return Math.max(current, Math.floor(Math.min(65536, 2*buckets, totalKiB/32, availableKiB/16)));
}

const file = (root: string, name: string) => path.join(root,"sys/net/netfilter/nf_conntrack_" + name);
async function value(root: string, name: string) {
  const raw = (await readFile(file(root,name),"utf8")).trim();
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw Error("Invalid connection counter");
  return Number(raw);
}

export async function connectionCapacity(root = "/proc") {
  try {
    const [used, limit] = await Promise.all([value(root,"count"),value(root,"max")]);
    return limit ? { used, limit } : null;
  } catch { return null; }
}

// Called once on an opted-in appliance after nftables loads conntrack.
// Never flush flows, shorten timeouts, or change a higher site limit.
export async function provisionCapacity(root = "/proc") {
  const [current,buckets,mem] = await Promise.all([
    value(root,"max"),value(root,"buckets"),readFile(path.join(root,"meminfo"),"utf8")
  ]);
  const total = Number(/^MemTotal:\s+(\d+) kB$/m.exec(mem)?.[1]);
  const available = Number(/^MemAvailable:\s+(\d+) kB$/m.exec(mem)?.[1]);
  const target = capacityTarget(current,buckets,total,available);
  if (current > 0 && target > current) {
    if (await value(root,"max") !== current) throw Error("Site limit changed during startup");
    await writeFile(file(root,"max"),String(target)+"\n",{flag:"r+"});
    if (await value(root,"max") !== target) throw Error("Kernel did not confirm the new capacity");
  }
  return { current, target };
}
