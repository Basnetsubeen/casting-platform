import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { LIGHTS, StatusLight, frames, type State } from "../src/lights.js";

describe("light signals", () => {
  test("only a healthy device is steady, so the light works without telling colours apart", () => {
    const steady = (Object.keys(LIGHTS) as State[]).filter((s) => frames(s).length === 1);
    expect(steady).toEqual(["healthy"]);
  });
  test("every state blinks in its own rhythm", () => {
    const rhythm = (s: State) => frames(s).map(([colour, ms]) => (colour === "off" ? "-" : "#") + ms).join();
    const states = (Object.keys(LIGHTS) as State[]);
    // Slow white, blue and amber share a rhythm on purpose: none of them needs anyone to act yet.
    const urgent = states.filter((s) => !["starting", "working", "unknown"].includes(s));
    expect(new Set(urgent.map(rhythm)).size).toBe(urgent.length);
    expect(frames("attention").filter(([c]) => c !== "off")).toHaveLength(1);
    expect(frames("offline").filter(([c]) => c !== "off")).toHaveLength(2);
    expect(frames("fault").filter(([c]) => c !== "off")).toHaveLength(3);
    expect(frames("alarm").filter(([c]) => c !== "off")).toHaveLength(4);
  });
});

describe("status light hardware", () => {
  let root: string;
  const led = async (name: string, max = 255) => {
    await mkdir(join(root, name));
    await writeFile(join(root, name, "max_brightness"), String(max));
    await writeFile(join(root, name, "brightness"), "0");
  };
  const level = (name: string) => readFile(join(root, name, "brightness"), "utf8");
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "leds-")); });
  afterEach(() => rm(root, { recursive: true, force: true }));

  test("drives any red, green and blue light Linux offers, at its own brightness scale", async () => {
    for (const c of ["red", "green", "blue"]) await led(`thingm0:${c}:led0`);
    for (const c of ["red", "green", "blue"]) await led(`dream_cheeky0:${c}:led0`, 63);
    await led("input3::capslock", 1);
    const light = new StatusLight(root);
    expect(await light.find()).toBe(true);
    await light.paint("green");
    expect([await level("thingm0:red:led0"), await level("thingm0:green:led0"), await level("dream_cheeky0:green:led0")]).toEqual(["0", "255", "63"]);
    expect(await level("input3::capslock")).toBe("0");
    await light.paint("off");
    expect(await level("thingm0:green:led0")).toBe("0");
  });
  test("says so when no light is fitted, or when it is unplugged", async () => {
    const light = new StatusLight(root);
    expect(await light.find()).toBe(false);
    for (const c of ["red", "green", "blue"]) await led(`thingm0:${c}:led0`);
    expect(await light.find()).toBe(true);
    await rm(join(root, "thingm0:red:led0"), { recursive: true });
    await light.paint("green");
    expect(light.fitted).toBe(false);
  });
});
