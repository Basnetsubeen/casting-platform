import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { choose, easy, setEasy, language, LANGUAGES, ready, setGuest, setHotel, t, tag } from "../i18n";
import words from "../i18n/words";

const lines = words.trim().split("\n").map((l) => l.split(" | ").map((c) => c.trim()));
const holes = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();

beforeEach(async () => { localStorage.clear(); setGuest(null, null); setHotel("en"); await ready(); });

describe("the word table", () => {
  it("has every phrase in every language, with the same gaps", () => {
    for (const l of lines) {
      expect(l, l[0]).toHaveLength(LANGUAGES.length);
      for (const c of l) { expect(c, l[0]).not.toBe(""); expect(holes(c), c).toBe(holes(l[0])); }
    }
    expect(new Set(lines.map((l) => l[0])).size).toBe(lines.length);
  });
  it("has every phrase a screen asks for", () => {
    const src = path.resolve(__dirname, ".."), known = new Set(lines.map((l) => l[0])), missing: string[] = [];
    for (const f of readdirSync(src, { recursive: true }) as string[]) {
      if (!/\.tsx?$/.test(f) || f.startsWith("__tests__") || / \d/.test(f)) continue;
      for (const m of readFileSync(path.join(src, f), "utf8").matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)) if (!known.has(m[1])) missing.push(`${f}: ${m[1]}`);
    }
    expect(missing).toEqual([]);
  });
});

describe("the TV's language", () => {
  it("follows the hotel, then the guest's booking, then what the guest chose", async () => {
    expect([language(), t("Close"), tag()]).toEqual(["en", "Close", undefined]);
    setHotel("fr"); await ready();
    expect(t("Close")).toBe("Fermer");
    setGuest("stay-1", "de"); await ready();
    expect([t("Room {room}", { room: "101" }), tag()]).toEqual(["Zimmer 101", "de"]);
    choose("ja"); await ready();
    expect(language()).toBe("ja");
  });
  it("forgets a choice with the stay", async () => {
    setGuest("stay-1", null); choose("ko"); await ready();
    setGuest("stay-2", null); await ready();
    expect(language()).toBe("en");
    setGuest("stay-1", null); await ready();
    expect(language()).toBe("en");
  });
  it("keeps the last language until the room is known, even when the hotel's comes first", async () => {
    localStorage.setItem("tvLanguage", JSON.stringify({ shown: "ja", choice: { stay: "s", language: "ja" } }));
    vi.resetModules();
    const fresh = await import("../i18n");
    await fresh.startLanguage(); fresh.setHotel("fr"); await fresh.ready();
    expect(fresh.language()).toBe("ja");
    fresh.setGuest("s", "de"); await fresh.ready();
    expect(fresh.language()).toBe("ja");
    fresh.setGuest("next", null); await fresh.ready();
    expect(fresh.language()).toBe("fr");
  });
  it("leaves the hotel's own words, and a language it doesn't know, alone", async () => {
    setGuest("s", "sv"); await ready();
    expect(language()).toBe("en");
    choose("es"); await ready();
    expect(t("Pillow menu by Chef Ana")).toBe("Pillow menu by Chef Ana");
  });
  it("starts the next page in the language it had, so nothing flashes in English", async () => {
    setGuest("s", "it"); await ready();
    expect(localStorage.getItem("tvLanguage")).toContain("it");
  });

  it("keeps larger text through a restart, for that stay only", async () => {
    const large = () => document.documentElement.classList.contains("easy");
    setEasy(true); expect([easy(), large()]).toEqual([false, false]); // nobody is checked in
    setGuest("stay-1", null); setEasy(true);
    expect([easy(), large()]).toEqual([true, true]);
    vi.resetModules();
    const fresh = await import("../i18n");
    void fresh.startLanguage(); expect(large()).toBe(true); // before the TV knows its room
    fresh.setGuest("stay-1", null); expect(large()).toBe(true);
    fresh.setGuest("stay-2", null); expect([fresh.easy(), large()]).toEqual([false, false]);
    fresh.setGuest("stay-1", null); expect(fresh.easy()).toBe(false);
  });
});
