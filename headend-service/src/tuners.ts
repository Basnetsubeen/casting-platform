import { existsSync, readdirSync } from "node:fs";

export type Tuner = { adapter: number; frontend: number; name: string; systems: string[]; cardSlot: boolean };
const KNOWN: Record<string, string> = { DVBT: "DVBT", DVBT2: "DVBT2", "DVBC/ANNEX_A": "DVBC", DVBS: "DVBS", DVBS2: "DVBS2" };

/** Reads what dvb-fe-tool prints about one tuner: its name, and the systems it can receive. */
export function readTuner(text: string): { name: string; systems: string[] } {
  const name = /^Device (.+?) \(\/dev\/dvb/m.exec(text)?.[1] ?? "TV tuner";
  const list = text.split(/Supported delivery systems?:/)[1] ?? "";
  return { name: name.slice(0, 80), systems: [...new Set([...list.matchAll(/\[?([A-Z][A-Z0-9/_-]+)\]?/g)].flatMap((m) => KNOWN[m[1]] ?? []))] };
}

export function tunerPaths(root = "/dev/dvb") {
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((a) => {
    const adapter = /^adapter(\d+)$/.exec(a);
    return adapter ? readdirSync(`${root}/${a}`).flatMap((f) => { const m = /^frontend(\d+)$/.exec(f); return m ? [{ adapter: +adapter[1], frontend: +m[1], cardSlot: existsSync(`${root}/${a}/ca0`) }] : []; }) : [];
  }).sort((x, y) => x.adapter - y.adapter || x.frontend - y.frontend);
}
