import words from "./words";

/** In the order of the columns in words.ts, the same as on the room TV. */
export const LANGUAGES = ["en", "de", "fr", "es", "it", "pt", "zh", "ja", "ko"] as const;
export type Language = (typeof LANGUAGES)[number];
const known = (l: unknown): l is Language => LANGUAGES.includes(l as Language);

let current: Language = "en", table = new Map<string, string>();

/** Sets what `t` answers. A screen calls it first when it draws, so everything on it is in one language. */
export function speak(language: string | null | undefined): Language {
  const next = known(language) ? language : "en";
  if (next !== current) {
    const column = LANGUAGES.indexOf(next);
    table = next === "en" ? new Map() : new Map(words.trim().split("\n").map((line) => { const c = line.split(" | "); return [c[0], c[column] ?? c[0]]; }));
    current = next;
  }
  return current;
}
/** For dates and money. Undefined in English, where the iPad's own format stays. */
export const tag = () => (current === "en" ? undefined : current);
export const nameOf = (l: Language) => { const n = new Intl.DisplayNames([l], { type: "language" }).of(l) ?? l; return n[0].toLocaleUpperCase(l) + n.slice(1); };
/** The phrase in the guest's language. The hotel's own words come back unchanged. */
export function t(text: string, gaps: Record<string, string | number> = {}): string {
  return (table.get(text) ?? text).replace(/\{(\w+)\}/g, (all, name: string) => (name in gaps ? String(gaps[name]) : all));
}

const KEY = "tabletLanguage";
/** What this guest chose. Another stay never sees it. */
export function chosen(stay: string | null): string | null {
  try { const k = JSON.parse(localStorage.getItem(KEY) ?? "{}"); return stay && k.stay === stay ? k.language : null; } catch { return null; }
}
export function choose(stay: string, language: Language) {
  try { localStorage.setItem(KEY, JSON.stringify({ stay, language })); } catch { /* it still changes, until the page is loaded again */ }
}
