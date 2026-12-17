type Guest = { title?: string | null; firstName?: string | null; lastName?: string | null };

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const cap = (s: string) =>
  s.toLocaleLowerCase().replace(/(^|[\s'-])(\S)/gu, (_, sep: string, c: string) => sep + c.toLocaleUpperCase());

export function formatName(format: string, g: Guest): string {
  const t = (g.title ?? "").trim();
  const f = (g.firstName ?? "").trim();
  const l = (g.lastName ?? "").trim();
  const map: Record<string, string> = {
    TITLE: t.toLocaleUpperCase(),
    Title: cap(t),
    title: t.toLocaleLowerCase(),
    First: cap(f),
    FIRST: f.toLocaleUpperCase(),
    LAST: l.toLocaleUpperCase(),
    Last: cap(l),
  };
  return squash(format.replace(/\{(\w+)\}/g, (m, k: string) => (k in map ? map[k] : m)));
}

export function welcomeSentence(sentence: string, name: string, hotel: string): string {
  let s = sentence.replace(/\{Name\}/g, () => name.trim()).replace(/\{Hotel\}/g, () => hotel);
  s = squash(s);
  // Dangling separator left when there is no name to follow it.
  return name.trim() ? s : s.replace(/\s*,$/, "");
}

export function roomKey(room: string, ignoreZeros: boolean): string {
  const r = room.trim();
  return ignoreZeros ? r.replace(/^0+(?=.)/, "") : r;
}
