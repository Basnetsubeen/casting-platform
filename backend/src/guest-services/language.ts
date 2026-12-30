/** FIAS has codes of its own beside the ISO ones (its specification, table GL). None of these is an ISO language. */
const FIAS: Record<string, string> = { ea: "en", ge: "de", sp: "es", po: "pt", rl: "ru", rs: "ru", ri: "id" };

/** The two-letter language of a guest, from whatever code the property system sent. Null when it isn't one. */
export function languageOf(code: string | null | undefined): string | null {
  const two = (code ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return /^[a-z]{2}$/.test(two) ? FIAS[two] ?? two : null;
}
