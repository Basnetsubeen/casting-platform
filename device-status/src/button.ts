import { constants, promises as fs } from "node:fs";
import { join } from "node:path";
import type { Colour } from "./lights.js";

/**
 * The reset button. A button wired to the board reports the restart key, and a USB button can be set to send F24.
 * F12 on a plugged-in keyboard does the same, so a test computer without a button can be tried.
 * The power button can't be used: the board itself cuts the power after four seconds.
 */
export const KEYS = [408, 194, 88];
const EVENT = 24;

export type Stage = "pressed" | "restart" | "between" | "factory";
/** The gap keeps a slow restart from becoming an erase. A button that is stuck does nothing. */
export function stage(heldMs: number): Stage | null {
  if (heldMs < 3000) return "pressed";
  if (heldMs < 10_000) return "restart";
  if (heldMs < 15_000) return "between";
  return heldMs < 30_000 ? "factory" : null;
}

/** Linux prints a bitmap of a device's keys in 64-bit words, highest first. */
export function hasKey(bitmap: string, keys: number[]) {
  const words = bitmap.trim().split(/\s+/).reverse();
  return keys.some((k) => ((BigInt("0x" + (words[Math.floor(k / 64)] || "0")) >> BigInt(k % 64)) & 1n) === 1n);
}

/** What the light shows while the button is held. Let go to choose. */
export const HOLDING: Record<Stage, [Colour, number][]> = {
  pressed: [["white", 1000]], restart: [["blue", 1000]], between: [["white", 1000]], factory: [["red", 100], ["off", 100]],
};

export class Button {
  private open = new Map<string, { file: fs.FileHandle; since: number | null }>();
  private looked = -Infinity;
  constructor(private readonly o: { root: string; now: () => number; restart: () => Promise<void>; factory: () => Promise<void> }) {}

  /** What the light should say while someone holds the button. */
  showing(): Stage | null {
    const held = [...this.open.values()].flatMap((d) => d.since === null ? [] : [this.o.now() - d.since]);
    return held.length ? stage(Math.max(...held)) : null;
  }

  private async close(name: string) {
    const device = this.open.get(name);
    this.open.delete(name);
    await device?.file.close().catch(() => {});
  }

  private async find() {
    const at = join(this.o.root, "sys/class/input");
    const names = (await fs.readdir(at).catch(() => [])).filter((n) => /^event\d+$/.test(n));
    for (const name of this.open.keys()) if (!names.includes(name)) await this.close(name);
    for (const name of names) {
      if (this.open.has(name) || !hasKey(await fs.readFile(join(at, name, "device/capabilities/key"), "utf8").catch(() => ""), KEYS)) continue;
      // Never wait for a key press: a waiting read would hold up every other file this program reads.
      const file = await fs.open(join(this.o.root, "dev/input", name), constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
      if (file) this.open.set(name, { file, since: null });
    }
  }

  async poll() {
    if (this.o.now() - this.looked > 5000) { await this.find(); this.looked = this.o.now(); }
    for (const [name, device] of this.open) {
      const buffer = Buffer.alloc(EVENT * 64);
      let size = 0;
      try { size = (await device.file.read(buffer, 0, buffer.length, null)).bytesRead; }
      // EAGAIN means no key was pressed. Anything else means it was unplugged, which is not a release.
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EAGAIN") await this.close(name); continue; }
      for (let i = 0; i + EVENT <= size; i += EVENT) {
        if (buffer.readUInt16LE(i + 16) !== 1 || !KEYS.includes(buffer.readUInt16LE(i + 18))) continue;
        const value = buffer.readInt32LE(i + 20);
        if (value === 1) device.since ??= this.o.now();
        if (value !== 0 || device.since === null) continue;
        const asked = stage(this.o.now() - device.since);
        device.since = null;
        if (asked === "restart") await this.o.restart();
        if (asked === "factory") await this.o.factory();
      }
    }
  }
}
