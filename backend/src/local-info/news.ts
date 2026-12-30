export type Headline = { title: string; source: string; at: string | null };

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, e: string) => {
  if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? all;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 31 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : "";
});
/** Plain text of one element. Feeds put HTML in titles, sometimes escaped twice. */
const text = (xml: string, tag: string) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]{0,4000}?)</${tag}>`, "i").exec(xml);
  if (!m) return "";
  const raw = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner: string) => inner);
  return decode(decode(raw).replace(/<[^>]{0,500}>/g, "")).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 200);
};

/** The newest headlines of an RSS or Atom feed. Older than two days isn't news. */
export function parseNews(file: Buffer, now: number): Headline[] {
  const xml = file.toString("utf8"), first = xml.search(/<(item|entry)[\s>]/i);
  if (first < 0) return [];
  const source = text(xml.slice(0, first), "title").slice(0, 60);
  const rows = (xml.slice(first).match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? []).slice(0, 100).flatMap((x) => {
    const title = text(x, "title"), at = Date.parse(text(x, "pubDate") || text(x, "published") || text(x, "updated") || text(x, "dc:date"));
    return title && !(at < now - 2 * 86_400_000) ? [{ title, source, at: Number.isNaN(at) ? null : at }] : [];
  });
  return rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 10).map((r) => ({ ...r, at: r.at === null ? null : new Date(r.at).toISOString() }));
}
