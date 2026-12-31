import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { forget, keep, kept } from "../src/kept.js";

let file: string;
const read = (t: string) => JSON.parse(t) as { n: number };
beforeEach(async () => { file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "kept-")), "deep", "a.json"); vi.spyOn(console, "error").mockImplementation(() => undefined); });

it("tells a new device from a damaged one", async () => {
  expect(await kept(file, read)).toBeNull();
  await keep(file, '{"n":1}');
  expect(await kept(file, read)).toEqual({ n: 1 });
  expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  await fs.writeFile(file, "");
  await expect(kept(file, read)).rejects.toThrow();
  expect(await fs.readFile(file, "utf8")).toBe("");
});
it.each([["empty", ""], ["cut short", '{"n":'], ["zeros", "\0\0\0\0\0\0\0"], ["gone", null]])("goes back to the save before it: %s", async (_name, harm) => {
  await keep(file, '{"n":1}'); await keep(file, '{"n":2}');
  if (harm === null) await fs.rm(file); else await fs.writeFile(file, harm);
  expect(await kept(file, read)).toEqual({ n: 1 });
  // Put right on disk too, and the next save keeps a good copy again.
  await keep(file, '{"n":3}'); await fs.writeFile(file, "");
  expect(await kept(file, read)).toEqual({ n: 1 });
});
it("stays deleted when deleted on purpose", async () => { await forget(file); await keep(file, '{"n":1}'); await keep(file, '{"n":2}'); await forget(file); expect(await kept(file, read)).toBeNull(); });
it("does not swallow a disk that can't be read", async () => { await fs.mkdir(file, { recursive: true }); await expect(kept(file, read)).rejects.toThrow(/EISDIR/); });
it("survives being killed in the middle of saving", async () => {
  const long = path.join(path.dirname(file), "b.json");
  for (let i = 0; i < 12; i++) {
    const p = spawn(process.execPath, ["--import", "tsx", "-e", `import("./src/kept.ts").then(async ({ keep }) => { console.log("go"); for (let n = 1; ; n++) await keep(${JSON.stringify(long)}, JSON.stringify({ n, fill: "x".repeat(400_000) })); })`], { cwd: path.resolve(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((r) => p.stdout.once("data", r));
    await new Promise((r) => setTimeout(r, 15 + i * 7));
    const done = new Promise((r) => p.once("exit", r)); p.kill("SIGKILL"); await done;
    const found = await kept(long, (t) => JSON.parse(t) as { n: number; fill: string });
    if (found) expect(found.fill).toHaveLength(400_000);
  }
}, 30_000);
// Every service is built on its own, so these files are copied. A fix in one has to reach the others.
it.each([
  ["kept.ts", ["network-config-service/src", "portal-service/src", "security-service/src", "headend-service/src", "device-manager/src", "device-status/src"]],
  ["runner.ts", ["shared-local", "portal-service/src", "security-service/src", "device-manager/src", "device-status/src"]],
  ["firewall.ts", ["security-service/src", "backend/src/fleet"]],
])("%s is the same file in every service", async (name, [first, ...others]) => {
  const root = path.resolve(import.meta.dirname, "../.."), read = (dir: string) => fs.readFile(path.join(root, dir, name), "utf8"), mine = await read(first);
  for (const dir of others) expect(await read(dir), dir).toBe(mine);
});
