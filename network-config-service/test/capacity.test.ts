import { expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { capacityTarget, connectionCapacity, provisionCapacity } from "../src/capacity.js";

it("bounds automatic connection tracking by hash size, memory and HA scan size", () => {
  expect(capacityTarget(6144,6144,720000,410000)).toBe(12288);
  expect(capacityTarget(6000,40000,512000,400000)).toBe(32000);
  expect(capacityTarget(6000,40000,512000,160000)).toBe(20000);
  expect(capacityTarget(6000,40000,4096000,4096000)).toBe(80000);
  expect(capacityTarget(6000,131072,8192000,4096000)).toBe(262144);
  expect(capacityTarget(6000,40000,512000,0)).toBe(6000);
  expect(capacityTarget(150000,40000,4096000,4096000)).toBe(150000);
});

it("raises only the limit and keeps an unreadable table distinct from an empty one", async () => {
  const root = await mkdtemp(join(tmpdir(),"gw-table-"));
  try {
    const dir = join(root,"sys/net/netfilter");
    await mkdir(dir,{ recursive:true });
    const file = (name:string) => join(dir,"nf_conntrack_"+name);
    expect(await connectionCapacity(root)).toBeNull();
    await writeFile(join(root,"meminfo"),"MemTotal: 720000 kB\nMemAvailable: 410000 kB\n");
    await writeFile(file("max"),"6144\n");
    await writeFile(file("buckets"),"6144\n");
    await writeFile(file("count"),"3145\n");
    expect(await provisionCapacity(root)).toEqual({current:6144,target:45000});
    expect(await connectionCapacity(root)).toEqual({used:3145,limit:45000});
    expect(await provisionCapacity(root)).toEqual({current:45000,target:45000});
    expect(await readFile(file("buckets"),"utf8")).toBe("22500\n");
    expect(await readFile(file("count"),"utf8")).toBe("3145\n");
    await writeFile(file("count"),"n/a");
    expect(await connectionCapacity(root)).toBeNull();
  } finally { await rm(root,{recursive:true,force:true}); }
});
