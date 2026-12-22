import { XMLParser } from "fast-xml-parser";

export class XmltvError extends Error {}
export type GuideRow = { guideId: string; startsAt: Date; endsAt: Date; title: string; description: string | null };

const hour = 60 * 60 * 1000;
const parser = new XMLParser({ ignoreAttributes: false, processEntities: false });
// processEntities is off (no entity expansion), so decode only the five predefined ones.
const named: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const decode = (s: string) => s.replace(/&(?:(lt|gt|quot|apos|amp)|#(\d+)|#x([0-9a-fA-F]+));/g, (m, n?: string, dec?: string, hex?: string) => {
  if (n) return named[n];
  const cp = dec ? Number(dec) : parseInt(hex!, 16);
  return cp >= 1 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : m;
});
const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const text = (v: unknown): string => {
  const first = arr(v as unknown)[0];
  const raw = first && typeof first === "object" ? (first as Record<string, unknown>)["#text"] : first;
  return raw === undefined || raw === null ? "" : decode(String(raw)).trim();
};

function time(value: unknown): Date {
  const s = typeof value === "string" ? value.trim() : "";
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-])(\d{2})(\d{2}))?$/.exec(s);
  if (!m) throw new XmltvError("Programme times must look like 20261212180000 +0000.");
  if (!m[7]) throw new XmltvError("Programme times need a UTC offset.");
  const [, y, mo, d, h, mi, sec = "0", sign, oh, om] = m;
  const utc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec);
  const date = new Date(utc - (sign === "-" ? -1 : 1) * (+oh * 60 + +om) * 60_000);
  const local = new Date(utc);
  if (Number.isNaN(date.getTime()) || local.getUTCFullYear() !== +y || local.getUTCMonth()+1 !== +mo ||
    local.getUTCDate() !== +d || +h > 23 || +mi > 59 || +sec > 59 || +oh > 14 || +om > 59 || (+oh === 14 && +om !== 0)) throw new XmltvError("Programme times must look like 20261212180000 +0000.");
  return date;
}

/** Bytes to text, by the XML declaration's encoding (UTF-8 when none is declared). */
export function decodeXmltv(bytes: Uint8Array): string {
  // The declaration is ASCII in every encoding we read, so sniff it as latin1.
  const declared = /^(?:\xEF\xBB\xBF)?<\?xml[^>]*?encoding\s*=\s*["']([A-Za-z0-9._-]{1,40})["']/.exec(Buffer.from(bytes.subarray(0, 200)).toString("latin1"))?.[1];
  let decoder: TextDecoder;
  try { decoder = new TextDecoder(declared ?? "utf-8", { fatal: true }); } catch {
    throw new XmltvError(`The guide file uses an encoding we can't read (${declared}). Save it as UTF-8.`);
  }
  try { return decoder.decode(bytes); } catch {
    throw new XmltvError(declared ? `The guide file isn't valid ${declared}.` : "The guide file isn't valid UTF-8. Save it as UTF-8 or declare its encoding.");
  }
}

/** Valid rows, plus the channel id and reason of every programme skipped as invalid. */
export function parseXmltv(xml: string): { rows: GuideRow[]; invalid: { guideId: string; reason: string }[] } {
  if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(xml)) throw new XmltvError("The guide file can't define its own DOCTYPE or entities.");
  let doc: { tv?: { programme?: unknown } };
  try { doc = parser.parse(xml); } catch { throw new XmltvError("The guide file isn't valid XML."); }
  const list = arr(doc.tv && typeof doc.tv === "object" ? (doc.tv.programme as Record<string, unknown> | Record<string, unknown>[] | undefined) : undefined);
  if (!list.length) throw new XmltvError("The guide file has no programmes.");
  const rows: GuideRow[] = [];
  const invalid: { guideId: string; reason: string }[] = [];
  for (const p of list) {
    const guideId = decode(String(p["@_channel"] ?? "")).trim().slice(0, 128);
    try {
      const title = text(p.title);
      if (!guideId || !title) throw new XmltvError("Every programme needs a channel and a title.");
      const startsAt = time(p["@_start"]);
      const endsAt = time(p["@_stop"]);
      const span = endsAt.getTime() - startsAt.getTime();
      if (span <= 0 || span > 24 * hour) throw new XmltvError("Each programme must last more than zero and at most 24 hours.");
      rows.push({ guideId, startsAt, endsAt, title: title.slice(0, 200), description: text(p.desc).slice(0, 500) || null });
    } catch (error) {
      if (!(error instanceof XmltvError)) throw error;
      invalid.push({ guideId, reason: error.message });
    }
  }
  return { rows, invalid };
}
