import { XMLParser } from "fast-xml-parser";

export class XmltvError extends Error {}
export type GuideRow = { guideId: string; startsAt: Date; endsAt: Date; title: string; description: string | null };

const hour = 60 * 60 * 1000;
const parser = new XMLParser({ ignoreAttributes: false, processEntities: false });
// processEntities is off (no entity expansion), so decode only the five predefined ones.
const decode = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_m, n: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[n]!);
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
  if (Number.isNaN(date.getTime()) || +mo > 12 || +d > 31 || +h > 23 || +mi > 59 || +sec > 59) throw new XmltvError("Programme times must look like 20261212180000 +0000.");
  return date;
}

export function parseXmltv(xml: string): GuideRow[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new XmltvError("The guide file can't contain a DOCTYPE.");
  let doc: { tv?: { programme?: unknown } };
  try { doc = parser.parse(xml); } catch { throw new XmltvError("The guide file isn't valid XML."); }
  const list = arr(doc.tv && typeof doc.tv === "object" ? (doc.tv.programme as Record<string, unknown> | Record<string, unknown>[] | undefined) : undefined);
  if (!list.length) throw new XmltvError("The guide file has no programmes.");
  return list.map((p) => {
    const guideId = decode(String(p["@_channel"] ?? "")).trim();
    const title = text(p.title);
    if (!guideId || !title) throw new XmltvError("Every programme needs a channel and a title.");
    const startsAt = time(p["@_start"]);
    const endsAt = time(p["@_stop"]);
    const span = endsAt.getTime() - startsAt.getTime();
    if (span <= 0 || span > 24 * hour) throw new XmltvError("Each programme must last more than zero and at most 24 hours.");
    return { guideId: guideId.slice(0, 128), startsAt, endsAt, title: title.slice(0, 200), description: text(p.desc).slice(0, 500) || null };
  });
}
