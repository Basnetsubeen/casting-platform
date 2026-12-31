// Teletext subtitles (ETSI EN 300 706), as far as subtitles use it. The appliance passes on only the lines of these pages.

export type Span = { text: string; /** 0 to 7: black, red, green, yellow, blue, magenta, cyan, white. */ color: number };
/** Lines of text. `row` runs from 1 at the top to 24, `left` and `right` are columns of 40. */
export type TextScreen = { kind: "text"; rows: { row: number; left: number; right: number; spans: Span[] }[] };

const FLIP = Array.from({ length: 256 }, (_, b) => { let r = 0; for (let i = 0; i < 8; i++) if (b & (1 << i)) r |= 128 >> i; return r; });
const DIGIT: Record<number, number> = {};
[0x15, 0x02, 0x49, 0x5e, 0x64, 0x73, 0x38, 0x2f, 0xd0, 0xc7, 0x8c, 0x9b, 0xa1, 0xb6, 0xfd, 0xea].forEach((code, value) => { DIGIT[code] = value; });

// Thirteen places have other letters in each country.
const PLACES = [0x23, 0x24, 0x40, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0x60, 0x7b, 0x7c, 0x7d, 0x7e];
const NATIONAL = ["£$@←½→↑#―¼‖¾÷", "#$§ÄÖÜ^_°äöüß", "#¤ÉÄÖÅÜ_éäöåü", "£$é°ç→↑#ùàòèì", "éïàëêùî#èâôûç", "ç$¡áéíóú¿üñèà", "#ůčťžýířéáěúš"].map((s) => Array.from(s));
// Broadcasters in these countries use the same places for their own letters, and nothing in the page says which.
const TABLES: Record<string, string> = { tr: "₺ğİŞÖÇÜĞışöçü", pl: "#ńąŻŚŁćóężśłź", hr: "#ËČĆŽĐŠëčćžđš", ro: "#¤ŢÂŞĂÎıţâşăî", et: "#õŠÄÖŽÜÕšäöžü", lv: "#$ŠėęŽčūšąųžį" };
const COUNTRY: Record<string, string> = { tur: "tr", pol: "pl", hrv: "hr", scr: "hr", slv: "hr", bos: "hr", srp: "hr", scc: "hr", ron: "ro", rum: "ro", est: "et", lav: "lv", lit: "lv" };
// The second set, for single letters that the first lacks. From 0x20.
const SECOND = Array.from(" ¡¢£$¥#§¤‘“«←↑→↓°±²³×µ¶·÷’”»¼½¾¿ ˋˊˆ˜¯˘˙¨.˚¸_˝˛ˇ―¹®©™♪₠‰∝   ⅛⅜⅝⅞ΩÆĐªĦ ĲĿŁØŒºÞŦŊŉĸæđðħıĳŀłøœßþŧŋ■");
const ACCENTS = ["", "\u0300", "\u0301", "\u0302", "\u0303", "\u0304", "\u0306", "\u0307", "\u0308", "\u0323", "\u030a", "\u0327", "\u0332", "\u030b", "\u0328", "\u030c"];

export class Teletext {
  private reading = false;
  private national = 0;
  private rows = new Map<number, number[]>(); // 40 codes, -1 for one that arrived damaged
  private extra = new Map<number, string>(); // letters from packet 26, by row * 40 + column

  private readonly own?: string[];

  /** The language decides the letters in a few countries. */
  constructor(private readonly page: number, language = "") {
    const own = TABLES[COUNTRY[language]];
    if (own) this.own = Array.from(own);
  }

  /** The screen after these lines, or nothing when they were not about this page. */
  feed(data: Uint8Array): TextScreen | undefined {
    let changed = false;
    for (let at = 0; at + 46 <= data.length; at += 46) {
      const b = (i: number) => FLIP[data[at + i]], digit = (i: number) => DIGIT[b(i)], a = digit(4), c = digit(5);
      if (a === undefined || c === undefined || ((a & 7) || 8) !== this.page >> 8) continue;
      const row = (a >> 3) | (c << 1);
      if (row === 0) {
        this.reading = digit(6) === (this.page & 15) && digit(7) === ((this.page >> 4) & 15);
        if (!this.reading) continue;
        if ((digit(9) ?? 0) & 8) { this.rows.clear(); this.extra.clear(); }
        const flags = digit(13) ?? 0;
        this.national = ((flags & 2) << 1) | ((flags & 4) >> 1) | ((flags & 8) >> 3);
        changed = true;
      } else if (this.reading && row <= 24) {
        this.rows.set(row, Array.from({ length: 40 }, (_, i) => { let v = b(6 + i), n = 0; for (let x = v; x; x >>= 1) n += x & 1; v &= 0x7f; return n % 2 ? v : -1; }));
        changed = true;
      } else if (this.reading && row === 26) {
        this.letters(b);
        changed = true;
      }
    }
    return changed ? this.screen() : undefined;
  }

  /** Packet 26 names a row, then letters for its columns. */
  private letters(b: (i: number) => number): void {
    let row = 0;
    for (let i = 7; i + 2 < 46; i += 3) {
      const v = ((b(i) >> 2) & 1) | ((b(i) >> 3) & 0b1110) | ((b(i + 1) & 0x7f) << 4) | ((b(i + 2) & 0x7f) << 11);
      const address = v & 63, mode = (v >> 6) & 31, data = v >> 11;
      if (address >= 40) {
        if (mode === 0x1f) return;
        if (mode === 0x04) row = address === 40 ? 24 : address - 40;
      } else if (row && data >= 0x20) {
        const letter = mode === 0x0f ? SECOND[data - 0x20] : mode >= 0x10 ? (String.fromCharCode(data) + ACCENTS[mode & 15]).normalize("NFC") : undefined;
        if (letter) this.extra.set(row * 40 + address, letter);
      }
    }
  }

  private letter(code: number): string {
    const place = PLACES.indexOf(code);
    return place >= 0 ? (this.own ?? NATIONAL[this.national] ?? NATIONAL[0])[place] : code === 0x7f ? "■" : String.fromCharCode(code);
  }

  private screen(): TextScreen {
    const rows: TextScreen["rows"] = [];
    for (const row of [...this.rows.keys()].sort((a, b) => a - b)) {
      const codes = this.rows.get(row)!, boxed = codes.includes(0x0b);
      let color = 7, inside = !boxed, left = -1, right = 0, gap = "";
      const spans: Span[] = [];
      codes.forEach((code, column) => {
        const control = code >= 0 && code < 0x20;
        if (code === 0x0b) inside = true;
        else if (code === 0x0a) inside = !boxed;
        else if (inside) {
          const letter = this.extra.get(row * 40 + column) ?? (control || code < 0 ? " " : this.letter(code));
          if (letter === " ") { if (left >= 0) gap += letter; }
          else {
            const last = spans[spans.length - 1];
            if (gap && last) last.text += gap;
            gap = "";
            if (last && last.color === color) last.text += letter; else spans.push({ text: letter, color });
            if (left < 0) left = column;
            right = column + 1;
          }
        }
        if (control && code < 8) color = code;
      });
      if (spans.length) rows.push({ row, left, right, spans });
    }
    return { kind: "text", rows };
  }
}
