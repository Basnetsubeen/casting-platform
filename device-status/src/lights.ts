import { promises as fs } from "node:fs";
import { join } from "node:path";

const COLOURS = {
  off: [0, 0, 0], green: [0, 255, 0], white: [255, 255, 255], blue: [0, 40, 255],
  amber: [255, 80, 0], red: [255, 0, 0], purple: [255, 0, 160],
} as const;
export type Colour = keyof typeof COLOURS;

/** Steady means fine, and so does the long blue of a spare. Anything else needs a look, and the number of flashes says how soon. */
export const LIGHTS = {
  healthy: { label: "Healthy", colour: "green", signal: "Steady", meaning: "Everything was checked and works." },
  standby: { label: "Ready as the spare", colour: "blue", signal: "Long on, short off", meaning: "The other device serves the hotel. This one takes over if it stops." },
  starting: { label: "Starting", colour: "white", signal: "Slow blink", meaning: "Wait up to ten minutes after power is connected." },
  working: { label: "Change in progress", colour: "blue", signal: "Slow blink", meaning: "An update or a network change is being tried. Don’t unplug the device." },
  attention: { label: "Needs attention", colour: "amber", signal: "1 flash", meaning: "Guests can carry on. Fix it when you can." },
  offline: { label: "No internet", colour: "red", signal: "2 flashes", meaning: "The device works, but it can’t reach the internet." },
  fault: { label: "Guests affected", colour: "red", signal: "3 flashes", meaning: "Something guests use has stopped." },
  alarm: { label: "Security alarm", colour: "purple", signal: "4 flashes", meaning: "The firewall was changed or a suspicious program is running." },
  unknown: { label: "Can’t check itself", colour: "amber", signal: "Slow blink", meaning: "Some checks have no recent result, so nothing is assumed to work." },
  locate: { label: "Here I am", colour: "blue", signal: "Fast blink", meaning: "Someone chose Find this device." },
} as const satisfies Record<string, { label: string; colour: Colour; signal: string; meaning: string }>;
export type State = keyof typeof LIGHTS;

export function frames(state: State): [Colour, number][] {
  const { colour, signal } = LIGHTS[state];
  if (state === "locate") return [["blue", 150], ["off", 150]];
  if (signal === "Steady") return [[colour, 1000]];
  if (signal === "Slow blink") return [[colour, 1000], ["off", 1000]];
  if (state === "standby") return [[colour, 4000], ["off", 400]];
  const count = Number(signal[0]);
  return Array.from({ length: count }, (_, i): [Colour, number][] => [[colour, 250], ["off", i + 1 < count ? 250 : 1500]]).flat();
}

type Lamp = { file: string; channel: 0 | 1 | 2; max: number };

/** Any light Linux lists with a red, a green and a blue part, such as a USB status light. */
export class StatusLight {
  private lamps: Lamp[] = [];
  private shown: Colour | null = null;
  constructor(private readonly root = "/sys/class/leds") {}
  get fitted() { return this.lamps.length > 0; }

  async find(): Promise<boolean> {
    const groups = new Map<string, Lamp[]>();
    for (const name of await fs.readdir(this.root).catch(() => [])) {
      const part = /^([^:]+):(red|green|blue)(?::|$)/.exec(name);
      if (!part) continue;
      const max = Number(await fs.readFile(join(this.root, name, "max_brightness"), "utf8").catch(() => 0));
      if (max > 0) groups.set(part[1], [...(groups.get(part[1]) ?? []),
        { file: join(this.root, name, "brightness"), channel: (["red", "green", "blue"].indexOf(part[2])) as Lamp["channel"], max }]);
    }
    const lamps = [...groups.values()].filter((g) => new Set(g.map((l) => l.channel)).size === 3).flat();
    if (lamps.map((l) => l.file).join() !== this.lamps.map((l) => l.file).join()) this.shown = null;
    this.lamps = lamps;
    return this.fitted;
  }

  async paint(colour: Colour) {
    if (colour === this.shown) return;
    try {
      for (const { file, channel, max } of this.lamps) await fs.writeFile(file, String(Math.round((COLOURS[colour][channel] * max) / 255)));
      this.shown = colour;
    } catch {
      // Unplugged. find() picks it up again when it returns.
      this.lamps = [];
      this.shown = null;
    }
  }
}
