export type FiasRecord = { type: string; fields: Record<string, string> };
type Charset = "utf-8" | "windows-1252";

const STX = 0x02;
const ETX = 0x03;
const MAX_BUF = 64 * 1024;

export function encode(r: FiasRecord, charset: Charset): Buffer {
  const text = r.type + "|" + Object.entries(r.fields).map(([k, v]) => `${k}${v.replace(/[|\x02\x03]/g, "")}|`).join("");
  // shortcut: windows-1252 encode treats U+0080-U+009F as Latin-1 and non-Latin-1 as "?", upgrade if € etc. is needed
  const body =
    charset === "utf-8"
      ? Buffer.from(text, "utf-8")
      : Buffer.from([...text].map((c) => (c.charCodeAt(0) <= 0xff ? c.charCodeAt(0) : 0x3f)));
  return Buffer.concat([Buffer.from([STX]), body, Buffer.from([ETX])]);
}

export class FiasDecoder {
  private buf = Buffer.alloc(0);
  private td: TextDecoder;
  constructor(charset: Charset) {
    this.td = new TextDecoder(charset);
  }

  push(chunk: Buffer): FiasRecord[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: FiasRecord[] = [];
    for (;;) {
      const first = this.buf.indexOf(STX);
      if (first < 0) { this.buf = Buffer.alloc(0); break; }
      const e = this.buf.indexOf(ETX, first + 1);
      if (e < 0) {
        // cap: a peer sending STX without ETX must not grow the buffer forever
        const rest = this.buf.subarray(this.buf.lastIndexOf(STX)); // keep only the newest partial frame
        this.buf = rest.length > MAX_BUF ? Buffer.alloc(0) : rest;
        break;
      }
      const s = this.buf.lastIndexOf(STX, e); // resync: restart at the last STX before ETX
      const [type, ...segs] = this.td.decode(this.buf.subarray(s + 1, e)).split("|");
      this.buf = this.buf.subarray(e + 1);
      const fields: Record<string, string> = {};
      for (const seg of segs) if (seg) fields[seg.slice(0, 2)] = seg.slice(2);
      out.push({ type, fields });
    }
    return out;
  }
}

export function fiasDate(yymmdd: string): string | null {
  const m = /^(\d\d)(\d\d)(\d\d)$/.exec(yymmdd);
  if (!m) return null;
  const iso = `20${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(iso + "T00:00:00Z"); // NaN for bad month/day; must never throw on PMS input
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso ? null : iso;
}
