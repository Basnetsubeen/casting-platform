import { useSyncExternalStore } from "react";

/** In the order of the columns in words.ts. */
export const LANGUAGES = ["en", "de", "fr", "es", "it", "pt", "zh", "ja", "ko"] as const;
export type Language = (typeof LANGUAGES)[number];
const known = (l: unknown): l is Language => LANGUAGES.includes(l as Language);

const KEY = "tvLanguage";
type Kept = { shown?: string; /** The stay that asked for larger text. */ easy?: string; choice?: { stay: string; language: string } };
const kept = (): Kept => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; } catch { return {}; } };
const keep = (k: Kept) => { try { localStorage.setItem(KEY, JSON.stringify({ ...kept(), ...k })); } catch { /* the TV still works, it only forgets */ } };

/** `stay` is undefined until this TV knows its room. */
let hotel: string | null = null, guest: string | null = null, stay: string | null | undefined;
let current: Language = "en", words = new Map<string, string>(), loading: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

async function show(next: Language) {
  // Loaded only where a TV needs them.
  const table = next === "en" ? "" : await import("./words").then((m) => m.default, () => null);
  if (table === null || next !== wanted()) return;
  const column = LANGUAGES.indexOf(next);
  words = new Map(table.trim().split("\n").map((line) => { const c = line.split(" | "); return [c[0].trim(), (c[column] ?? c[0]).trim()]; }));
  current = next;
  document.documentElement.lang = next;
  listeners.forEach((l) => l());
}

/** What the guest chose, then their booking, then the hotel. Until those are known, what this TV showed last. */
function wanted(): Language {
  const { choice, shown } = kept();
  if (stay === undefined && known(shown)) return shown;
  return [stay && choice?.stay === stay ? choice.language : null, guest, hotel ?? shown].find(known) ?? "en";
}
/** Larger text and stronger contrast. Like the language, a restart keeps it and the next stay starts without. */
export const easy = () => { const k = kept().easy; return !!k && (stay === undefined || k === stay); };
export function setEasy(on: boolean) { if (stay) keep({ easy: on ? stay : undefined }); update(); listeners.forEach((l) => l()); }
function update() { document.documentElement.classList.toggle("easy", easy()); const next = wanted(); if (next !== current) loading = show(next); }

/** Resolves when the words on screen match the language asked for. */
export const ready = () => loading;
/** Before the first screen, so a page doesn't start in English and change. */
export function startLanguage() { update(); return loading; }
export function setHotel(language: string | undefined) { hotel = language ?? "en"; update(); }
/** The console's preview: nothing is kept, and it is nobody's room. */
export function setPreview(language: string | undefined) { stay = null; guest = null; hotel = language ?? "en"; update(); }
export function setGuest(id: string | null, language: string | null | undefined) {
  const changed = stay !== id;
  stay = id; guest = language ?? null;
  // Another stay ends the last guest's choice for good.
  const { choice, easy: large } = kept();
  if (choice && choice.stay !== id) keep({ choice: undefined });
  if (large && large !== id) keep({ easy: undefined });
  update(); keep({ shown: wanted() });
  if (changed) listeners.forEach((l) => l());
}
/** A choice ends with the stay, so there is none without one. */
export const canChoose = () => !!stay;
export function choose(language: Language) { if (stay) keep({ choice: { stay, language } }); update(); keep({ shown: wanted() }); }

export const language = () => current;
/** For dates and numbers. Undefined in English, where each screen keeps the format it had. */
export const tag = () => (current === "en" ? undefined : current);
export const nameOf = (l: Language) => { const n = new Intl.DisplayNames([l], { type: "language" }).of(l) ?? l; return n[0].toLocaleUpperCase(l) + n.slice(1); };
/** The phrase in the guest's language. The hotel's own words come back unchanged. */
export function t(text: string, gaps: Record<string, string | number> = {}): string {
  return (words.get(text) ?? text).replace(/\{(\w+)\}/g, (all, name: string) => (name in gaps ? String(gaps[name]) : all));
}
/** Draws the screen again when the language, or whether it can be chosen, changes. */
export const useLanguage = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => current + canChoose() + easy());
