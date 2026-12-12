import { parseSource } from "./source.js";

export type ImportRow = { number: number; name: string; kind: "TV" | "RADIO"; source: string; guideId: string | null };
export type Rejected = { line: number; text: string; reason: string };

const attrs = (line: string) => Object.fromEntries([...line.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1].toLowerCase(), m[2]]));

export function parseM3u(text: string): { channels: ImportRow[]; rejected: Rejected[] } {
  const channels: ImportRow[] = [];
  const rejected: Rejected[] = [];
  const seen = new Set<number>();
  let info: { line: number; text: string } | null = null;
  let position = 0;
  const dangling = () => info && rejected.push({ line: info.line, text: info.text, reason: "No address after this entry" });

  text.replace(/^﻿/, "").split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    if (/^#EXTINF/i.test(line)) { dangling(); info = { line: i + 1, text: line }; return; }
    if (line.startsWith("#")) return;
    const entry = info;
    info = null;
    const reject = (reason: string) => rejected.push({ line: i + 1, text: line, reason });
    const source = parseSource(line);
    if (!source) return reject("Not a multicast udp:// or rtp:// address");
    position += 1;
    const a = entry ? attrs(entry.text) : {};
    const chno = a["tvg-chno"]?.trim();
    const number = chno ? (/^\d+$/.test(chno) ? Number(chno) : 0) : position;
    if (number < 1 || number > 9999) return reject("Channel number must be 1–9999");
    if (seen.has(number)) return reject(`Duplicate channel number ${number}`);
    seen.add(number);
    // Blank the quoted attribute values first so a comma inside one isn't taken as the name separator.
    const bare = entry?.text.replace(/"[^"]*"/g, (q) => " ".repeat(q.length)) ?? "";
    const name = (bare.includes(",") ? entry!.text.slice(bare.lastIndexOf(",") + 1).trim() : "") || `Channel ${number}`;
    channels.push({
      number,
      name: name.slice(0, 80),
      kind: /radio/i.test(a["group-title"] ?? "") ? "RADIO" : "TV",
      source,
      guideId: a["tvg-id"]?.trim() || null,
    });
  });
  dangling();
  return { channels, rejected };
}
