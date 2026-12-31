/** One sound track of a stream, as iptv-probe heard it. */
export type Track = { pid: number; language: string; described: boolean };
/** Subtitles of a stream, as iptv-probe read them. `deaf` also describes sounds. */
export type Subtitle = { pid: number; language: string; kind: "teletext" | "dvb"; page: number; extra: number; deaf: boolean };
/** Everything of a stream that a guest can choose from. */
export type Line = Track | Subtitle;
const isSound = (l: Line): l is Track => "described" in l;
/** What a guest can choose. */
export type Sound = { id: string; name: string };

// Broadcasters may use the older bibliographic codes, which Intl doesn't know.
const OLD: Record<string, string> = { alb: "sq", arm: "hy", baq: "eu", bur: "my", chi: "zh", cze: "cs", dut: "nl", fre: "fr", geo: "ka", ger: "de", gre: "el", ice: "is",
  mac: "mk", mao: "mi", may: "ms", per: "fa", rum: "ro", slo: "sk", tib: "bo", wel: "cy" };

/** Same order and names as iptv-hls/src/sound.ts (separate package, so copied). */
export function soundIds(languages: string[]): string[] {
  const used = new Map<string, number>();
  return languages.map((language) => {
    const n = (used.get(language) ?? 0) + 1;
    used.set(language, n);
    return n > 1 ? `${language}-${n}` : language;
  });
}

/** Each language in its own words, because that is how a guest looks for it. */
function nameOf(code: string): string | undefined {
  if (code === "qaa") return "Original";
  if (code === "und" || code === "mis" || code === "mul" || code === "zxx") return;
  const tag = OLD[code] ?? code;
  try {
    const name = new Intl.DisplayNames([tag], { type: "language", fallback: "none" }).of(tag);
    return name && name[0].toLocaleUpperCase(tag) + name.slice(1);
  } catch { return; }
}

/** The choices of one stream. Empty with a single track: then there is nothing to choose. */
export function soundsOf(lines: Line[] | undefined): Sound[] {
  const tracks = (lines ?? []).filter(isSound);
  if (tracks.length < 2) return [];
  const ids = soundIds(tracks.map((t) => t.language)), names = tracks.map((t, i) => (nameOf(t.language) ?? `Sound ${i + 1}`) + (t.described ? ", audio description" : ""));
  return tracks.map((_, i) => { const n = names.slice(0, i).filter((v) => v === names[i]).length; return { id: ids[i], name: names[i] + (n ? ` ${n + 1}` : "") }; });
}

// The TV draws only Latin letters from teletext. Subtitles sent as pictures always work.
const OTHER_LETTERS = new Set(["ru", "uk", "bg", "mk", "be", "el", "ar", "fa", "he"]);

/** Each language once. The names are those of iptv-hls, so they stay the same when a backup source takes over. */
export function subtitlesOf(lines: Line[] | undefined): (Sound & Pick<Subtitle, "pid" | "kind" | "page" | "extra">)[] {
  const list = (lines ?? []).filter((l): l is Subtitle => !isSound(l))
    .filter((s) => s.kind === "dvb" || !OTHER_LETTERS.has(OLD[s.language] ?? Intl.getCanonicalLocales(s.language)[0]))
    .sort((a, b) => Number(a.deaf) - Number(b.deaf) || Number(b.kind === "dvb") - Number(a.kind === "dvb"));
  const ids = list.map((s) => s.language + (s.deaf ? "-h" : ""));
  return list.map(({ pid, language, kind, page, extra, deaf }, i) => ({ id: ids[i], name: (nameOf(language) ?? "Subtitles") + (deaf ? ", hard of hearing" : ""), pid, kind, page, extra }))
    .filter((_, i) => ids.indexOf(ids[i]) === i).slice(0, 8);
}

/** Only what looks like a track. The probe is a separate program. */
export function readTracks(raw: unknown): Track[] {
  return (Array.isArray(raw) ? raw : []).filter((t): t is Track => Number.isInteger(t?.pid) && t.pid > 0 && t.pid < 0x1fff && /^[a-z]{3}$/.test(t.language) && typeof t.described === "boolean")
    .slice(0, 4).map(({ pid, language, described }) => ({ pid, language, described }));
}

export function readSubtitles(raw: unknown): Subtitle[] {
  const page = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 0xffff;
  return (Array.isArray(raw) ? raw : []).filter((s): s is Subtitle => Number.isInteger(s?.pid) && s.pid > 0 && s.pid < 0x1fff && /^[a-z]{3}$/.test(s.language) && ["teletext", "dvb"].includes(s.kind)
    && page(s.page) && page(s.extra) && typeof s.deaf === "boolean").slice(0, 16).map(({ pid, language, kind, page, extra, deaf }) => ({ pid, language, kind, page, extra, deaf }));
}
