import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { Button, KEYS, hasKey, stage } from "../src/button.js";

const event = (code: number, value: number, type = 1) => { const b = Buffer.alloc(24); b.writeUInt16LE(type, 16); b.writeUInt16LE(code, 18); b.writeInt32LE(value, 20); return b; };
let root: string, now = 0, done: string[];
const add = async (name: string, keys: string) => {
  await fs.mkdir(join(root, "sys/class/input", name, "device/capabilities"), { recursive: true });
  await fs.writeFile(join(root, "sys/class/input", name, "device/capabilities/key"), keys + "\n");
  await fs.mkdir(join(root, "dev/input"), { recursive: true });
  await fs.writeFile(join(root, "dev/input", name), "");
};
const send = (name: string, ...events: Buffer[]) => fs.appendFile(join(root, "dev/input", name), Buffer.concat(events));
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "button-")); now = 1000; done = []; });
const button = () => new Button({ root, now: () => now, restart: async () => { done.push("restart"); }, factory: async () => { done.push("factory"); } });

test("how long it was held decides what happens, with a gap between restart and erase", () => {
  expect([0, 2999, 3000, 9999, 10_000, 14_999, 15_000, 20_000, 29_999, 30_000, 600_000].map(stage))
    .toEqual(["pressed", "pressed", "restart", "restart", "between", "between", "factory", "factory", "factory", null, null]);
});

test("only devices that have the key are read", () => {
  // Bit 408 sits in the seventh 64-bit word. The kernel prints the highest word first.
  const words = Array.from({ length: 7 }, () => 0n); words[6] = 1n << 24n;
  expect(hasKey([...words].reverse().map((w) => w.toString(16)).join(" "), KEYS)).toBe(true);
  expect(hasKey("10000000000000 0", KEYS)).toBe(false); // A power button.
  expect(hasKey("", KEYS)).toBe(false);
});

describe("a button on the case", () => {
  const RESET = "1000000 0 0 0 0 0 0";
  test("restarts after 3 seconds, on release", async () => {
    await add("event2", RESET); const b = button();
    await b.poll(); await send("event2", event(408, 1)); await b.poll();
    expect(b.showing()).toBe("pressed");
    now += 5000; await send("event2", event(408, 2)); await b.poll();
    expect([b.showing(), done]).toEqual(["restart", []]);
    await send("event2", event(408, 0)); await b.poll();
    expect([b.showing(), done]).toEqual([null, ["restart"]]);
  });
  test("erases after 15 seconds, on release, and only once", async () => {
    await add("event2", RESET); const b = button();
    await b.poll(); await send("event2", event(408, 1)); await b.poll();
    now += 17_000; await b.poll();
    expect([b.showing(), done]).toEqual(["factory", []]);
    await send("event2", event(408, 0)); await b.poll(); await b.poll();
    expect(done).toEqual(["factory"]);
  });
  test("a short press, the gap and a stuck button do nothing", async () => {
    await add("event2", RESET); const b = button(); await b.poll();
    for (const held of [500, 12_000, 45_000]) { await send("event2", event(408, 1)); await b.poll(); now += held; await send("event2", event(408, 0)); await b.poll(); }
    expect(done).toEqual([]);
  });
  test("unplugging it while it is held is not a release", async () => {
    await add("event2", RESET); const b = button(); await b.poll();
    await send("event2", event(408, 1)); await b.poll(); now += 17_000;
    await fs.rm(join(root, "sys/class/input/event2"), { recursive: true }); await b.poll();
    expect([b.showing(), done]).toEqual([null, []]);
  });
  test("other keys are ignored", async () => {
    await add("event2", RESET); const b = button(); await b.poll();
    await send("event2", event(30, 1), event(408, 1, 4)); await b.poll(); now += 17_000; await send("event2", event(30, 0)); await b.poll();
    expect([b.showing(), done]).toEqual([null, []]);
  });
});
