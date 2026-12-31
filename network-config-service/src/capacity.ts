import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Budget one KiB per flow for planning. Actual kernel accounting depends on
// extensions. Limit the estimated footprint and hash chain length separately.
// Keep 15/16 of RAM and 7/8 of currently available memory for other work.
// Match the maximum guest generation accepted by hotel-pair. Existing higher
// operator limits always win. Grow buckets first, never assume a write worked.
function memoryBudget(totalKiB: number, availableKiB: number) {
  if (![totalKiB,availableKiB].every(n => Number.isSafeInteger(n) && n > 0) ||
      availableKiB > totalKiB) return 0;
  return Math.floor(Math.min(262144, totalKiB/16, availableKiB/8));
}

export function capacityTarget(current: number, buckets: number, totalKiB: number, availableKiB: number) {
  if (![current,buckets,totalKiB,availableKiB].every(n => Number.isSafeInteger(n) && n > 0) ||
      availableKiB > totalKiB) return current;
  return Math.max(current, Math.min(2*buckets, memoryBudget(totalKiB,availableKiB)));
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
  const budget = memoryBudget(total,available);
  let actualBuckets = buckets;
  if (current > 0 && current < budget && buckets > 0 && budget > 2*buckets) {
    // Only the initial network namespace can grow the table. A read-only
    // kernel still gets a safe target based on its original bucket count.
    if (await value(root,"buckets") !== buckets) throw Error("Site hash size changed during startup");
    try {
      await writeFile(file(root,"buckets"),String(Math.ceil(budget/2))+"\n",{flag:"r+"});
    } catch (error) {
      if (!["EACCES","EPERM","EROFS","EINVAL","ENOMEM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
    actualBuckets = await value(root,"buckets");
  }
  const target = capacityTarget(current,actualBuckets,total,available);
  if (current > 0 && target > current) {
    if (await value(root,"max") !== current) throw Error("Site limit changed during startup");
    await writeFile(file(root,"max"),String(target)+"\n",{flag:"r+"});
    if (await value(root,"max") !== target) throw Error("Kernel did not confirm the new capacity");
  }
  return { current, target };
}
