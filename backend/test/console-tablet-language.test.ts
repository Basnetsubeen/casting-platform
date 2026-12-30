import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LANGUAGES, speak, t, tag } from "../../cms/app/tablet/language.js";
import words from "../../cms/app/tablet/words.js";
import tvWords from "../../tv-landing/src/i18n/words.js";
import { TV_LANGUAGES } from "../src/tv/schema.js";

const dir = new URL("../../cms/app/tablet/", import.meta.url), read = (f: string) => readFileSync(new URL(f, dir), "utf8"), src = (f: string) => readFileSync(new URL("../src/" + f, import.meta.url), "utf8");
const lines = words.trim().split("\n").map((l) => l.split(" | ")), holes = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
const screens = readdirSync(dir).filter((f) => /^[A-Za-z]+\.tsx$/.test(f) && f !== "layout.tsx");
const strings = (text: string, from: RegExp) => [...(from.exec(text)?.[0] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);

describe("the room iPad's words", () => {
  it("are there in every language, with the same gaps", () => {
    expect(LANGUAGES).toEqual(TV_LANGUAGES);
    for (const l of lines) { expect(l, l[0]).toHaveLength(LANGUAGES.length); for (const c of l) { expect(c.trim(), l[0]).not.toBe(""); expect(holes(c), c).toBe(holes(l[0])); } }
    expect(new Set(lines.map((l) => l[0])).size).toBe(lines.length);
  });
  it("say the same as the TV beside it", () => {
    const tv = new Map(tvWords.trim().split("\n").map((l) => [l.split(" | ")[0], l]));
    for (const l of words.trim().split("\n")) { const other = tv.get(l.split(" | ")[0]); if (other) expect(l).toBe(other); }
  });
  it("cover what every screen, the room's devices and the hotel's answers say", () => {
    const stay = read("Stay.tsx"), routines = read("Routines.tsx"), asked = new Set<string>();
    for (const f of screens) for (const m of read(f).matchAll(/\b(?:t|open|setState)\("([^"]+)"/g)) asked.add(m[1]);
    for (const w of [...stay.matchAll(/^ {2}\["([^"]+)", \w+\],$/gm)].map((m) => m[1])) asked.add(w);
    for (const w of [...Object.values({ a: /data\.requestOptions \?\? \[[^\]]+\]/, b: /\(\[\["open"[^)]+\)/ }).flatMap((r) => strings(stay, r)), ...strings(read("Dining.tsx"), /ORDER_STATE.+/).slice(0), "Bright", "Reading", "Cinema", "Sleep", "All off"]) asked.add(w);
    for (const m of routines.matchAll(/name: "([^"]+)"/g)) asked.add(m[1]);
    for (const w of [...strings(routines, /const labels = \{[^}]+\}/), "Sending", "Sent", "Updated", "Unconfirmed", "On", "Off", "Open", "Close"]) asked.add(w);
    const controls = src("room-controls.ts");
    for (const w of [...strings(controls, /const light = .+/), ...strings(controls, /const (?:shade|curtain) = .+/), "Curtain", "Sheer"]) asked.add(w);
    for (const w of ["on", "off", "open", "closed", "opening", "closing", "stopped", "cool", "heat", "auto", "dry", "fan_only", "heat_cool", "low", "medium", "high"]) asked.add(w);
    for (const m of (/const WMO[^;]+;/.exec(src("local-info/providers.ts"))![0]).matchAll(/: "([^"]+)"/g)) asked.add(m[1]);
    const act = src("tablets.ts"); for (const m of act.slice(act.indexOf('"/api/tablet/actions"')).matchAll(/reply\.\w+\("([^"]+)"\)/g)) asked.add(m[1]);
    const known = new Set(lines.map((l) => l[0]));
    known.add("setup").add("Use the hotel tablet network."); for (const id of ["open", "close", "stop"]) asked.delete(id); // what the buttons send, not what they say
    expect([...asked].filter((w) => !known.has(w))).toEqual([]);
  });
  it("leave no English behind on a guest's screen", () => {
    const left = screens.flatMap((f) => [...read(f).replace(/<form[\s\S]+?<\/form>/, "").matchAll(/(?<!=)>\s*([A-Z][a-z]+[^<>{}=;()]*)<|(?:aria-label|placeholder)="([^"]+)"/g)].map((m) => f + ": " + (m[1] ?? m[2]).trim()));
    expect(left.filter((l) => !/This preview has no receiver|Guest Wi-Fi is simulated/.test(l))).toEqual([]);
  });
  it("change with the language, and leave the hotel's own words alone", () => {
    expect([speak("de"), t("Close"), t("Pillow menu by Chef Ana"), tag()]).toEqual(["de", "Schließen", "Pillow menu by Chef Ana", "de"]);
    expect([speak("sv"), t("Close"), tag()]).toEqual(["en", "Close", undefined]);
  });
});
