// @vitest-environment node
import { describe, expect, it } from "vitest";
import { broadcastLines as lines, teletextPage } from "./teletextPage";
import dvb from "./dvb-pictures.json";
import { Pictures } from "../tuner/pictures";
import { Subtitles, type Piece, type Screen } from "../tuner/subtitles";
import { Teletext } from "../tuner/teletext";

const bytes = (text: string) => Uint8Array.from(Buffer.from(text, "base64"));
const said = (s: ReturnType<Teletext["feed"]>) => s?.rows.map((r) => r.spans.map((v) => v.text).join("")) ?? null;

describe("teletext subtitles", () => {
  it("shows the lines of its own page, and clears them", () => {
    const t = new Teletext(0x888);
    expect(said(t.feed(teletextPage(0x888, [{ row: 20, text: "Hello there" }, { row: 22, text: "second line" }])))).toEqual(["Hello there", "second line"]);
    expect(t.feed(teletextPage(0x777, [{ row: 20, text: "Autre langue" }]))).toBeUndefined();
    expect(said(t.feed(teletextPage(0x888, [])))).toEqual([]);
  });
  it("uses the letters of the country", () => {
    const of = (national: number, text: string) => said(new Teletext(0x888).feed(teletextPage(0x888, [{ row: 20, text }], national)));
    expect(of(0, "#5 [ ]")).toEqual(["£5 ← →"]);
    expect(of(1, "Gr}~e, [pfel {hnlich |l")).toEqual(["Grüße, Äpfel ähnlich öl"]);
    expect(of(2, "}ngstr|m [ker")).toEqual(["ångström Äker"]);
    expect(of(4, "d@j` ~a |t|")).toEqual(["dàjè ça ôtô"]);
    expect(of(5, "se|or [_")).toEqual(["señor áú"]);
  });
  it("knows the letters that only the language tells", () => {
    const of = (language: string, text: string) => said(new Teletext(0x888, language).feed(teletextPage(0x888, [{ row: 20, text }])));
    expect(of("pol", "|e{ `y@")).toEqual(["śeż ęyą"]);
    expect(of("tur", "{ey")).toEqual(["şey"]);
    expect(of("hrv", "~kola {a}a")).toEqual(["škola ćađa"]);
  });
  it("keeps the colours of the speakers, and leaves out what is not in the box", () => {
    const [row] = new Teletext(0x888).feed(teletextPage(0x888, [{ row: 20, text: "\x03Yes\x06No\x0a\x0ahidden" }]))!.rows;
    expect(row).toMatchObject({ row: 20, spans: [{ text: "Yes ", color: 3 }, { text: "No", color: 6 }] });
  });
  it("adds letters that need a second code, wherever they come in the page", () => {
    // Packet 26: at row 20, column 5, an s with a caron, and a music note from the second set at column 7.
    const extra = lines.enhance([[40 + 20, 0x04, 0], [5, 0x1f, 0x73], [7, 0x0f, 0x55], [63, 0x1f, 0x7f]]);
    const t = new Teletext(0x888), page = teletextPage(0x888, [{ row: 20, text: "abs *" }]);
    const at = lines.splice(page, 1, extra(0x888));
    expect(said(t.feed(at))).toEqual(["abš ♪"]);
  });
  it("survives rubbish and half a line", () => {
    const t = new Teletext(0x888), page = teletextPage(0x888, [{ row: 20, text: "Hello" }]);
    expect(t.feed(new Uint8Array())).toBeUndefined();
    expect(t.feed(Uint8Array.from({ length: 460 }, (_, i) => (i * 37) & 255))).toBeUndefined();
    expect(said(t.feed(page.slice(0, 46 + 30)))).toEqual([]);
    const hurt = page.slice(); hurt[46 + 6 + 5] ^= 1; // one bit in "l" on the way: that letter is a space
    expect(said(t.feed(hurt))![0]).toMatch(/^H.*o$/);
  });
});

describe("subtitles sent as pictures", () => {
  it.each(["two", "four", "eight"] as const)("draws %s-bit pictures as FFmpeg's own decoder does", (kind) => {
    const p = new Pictures(1, kind === "four" ? 2 : 1), shown = p.feed(bytes(dvb[kind].show))!, want = bytes(dvb[kind].rgb);
    expect(shown).toMatchObject({ width: 720, height: 576 });
    expect(shown.items).toHaveLength(1);
    const { x, y, w, h, rgba } = shown.items[0];
    expect(x).toBeGreaterThanOrEqual(260); // FFmpeg may cut the empty edge off
    let worst = 0;
    // The colours under a half-clear pixel are those of the black picture behind it.
    for (let r = 0; r < 12; r++) for (let c = 0; c < 48; c++) for (let i = 0; i < 3; i++) {
      const row = r + 480 - y, column = c + 260 - x, at = (row * w + column) * 4, mine = row >= 0 && row < h && column >= 0 && column < w ? (rgba[at + i] * rgba[at + 3]) / 255 : 0;
      worst = Math.max(worst, Math.abs(mine - want[(r * 48 + c) * 3 + i]));
    }
    expect(worst).toBeLessThan(4);
    expect(p.feed(bytes(dvb[kind].hide))!.items).toEqual([]);
  });
  it("ignores another language on the same stream", () => {
    expect(new Pictures(7, 8).feed(bytes(dvb.two.show))).toBeUndefined();
  });
  it("survives data that is cut, scrambled or asks for far too much", () => {
    const good = bytes(dvb.eight.show);
    for (let n = 0; n < good.length; n += 7) new Pictures(1, 1).feed(good.slice(0, n));
    for (let seed = 1; seed < 400; seed++) {
      const bad = good.slice();
      for (let k = 0; k < 6; k++) bad[(seed * 7919 + k * 104729) % bad.length] = (seed * 31 + k * 17) & 255;
      new Pictures(1, 1).feed(bad);
    }
    const seg = (t: number, b: number[]) => [0x0f, t, 0, 1, b.length >> 8, b.length & 255, ...b];
    const huge = Uint8Array.from([0x20, 0, ...seg(0x10, [5, 8, ...Array.from({ length: 60 }, (_, i) => [i, 0, 0, 0, 0, 0]).flat()]), ...Array.from({ length: 60 }, (_, i) => seg(0x11, [i, 8, 0xff, 0xff, 0xff, 0xff, 0x6c, 0, 0, 0])).flat(), ...seg(0x80, []), 0xff]);
    const shown = new Pictures(1, 1).feed(huge);
    expect(shown?.items ?? []).toEqual([]);
  });
});

describe("showing them with the picture", () => {
  const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64"), text = (t: string) => b64(teletextPage(0x888, t ? [{ row: 20, text: t }] : []));
  const tracks = [{ id: "eng", pid: 1, kind: "teletext", page: 0x888, extra: 0 }, { id: "deu", pid: 2, kind: "dvb", page: 1, extra: 1 }];
  const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  /** `files` is what the appliance has beside each piece of the picture. */
  async function player(files: Record<string, unknown>) {
    const shown: Screen[] = [], asked: string[] = [], video = { currentTime: 0 };
    const s = new Subtitles(video, (v) => shown.push(v), async (url) => { asked.push(url); if (!(url in files)) throw Error("404"); return files[url] as Piece; });
    return { s, video, asked, shown, words: () => { const v = shown[shown.length - 1]; return !v ? null : v.kind === "text" ? v.rows.flatMap((r) => r.spans.map((x) => x.text)).join("|") : `${v.items.length} pictures`; },
      at: (t: number) => { video.currentTime = t; s.tick(); } };
  }
  const HOUR = 3600 * 90_000;
  const one = { start: HOUR, tracks, units: [[1, HOUR + 90_000, text("first")], [1, HOUR + 3 * 90_000, text("")], [2, HOUR + 90_000, dvb.two.show]] };
  const two = { start: HOUR + 4 * 90_000, tracks, units: [[1, HOUR + 3.5 * 90_000, text("late")], [1, HOUR + 5 * 90_000, text("second")]] };

  it("asks for nothing until a guest wants subtitles, then shows them at their moment", async () => {
    const p = await player({ "/a.json": one, "/b.json": two });
    p.s.piece("/a.ts", 100); p.s.piece("/b.ts", 104);
    await flush(); p.at(101.2);
    expect(p.asked).toEqual([]);
    p.s.choose("eng"); p.at(101.2); await flush();
    expect(p.asked).toEqual(["/a.json", "/b.json"]);
    p.at(100.5); expect(p.words()).toBe(null);
    p.at(101.1); expect(p.words()).toBe("first");
    p.at(103.05); expect(p.words()).toBe("first"); // a page that is cleared and written again must not blink
    p.at(103.4); expect(p.words()).toBe(null);
    p.at(103.6); expect(p.words()).toBe("late");
    p.at(105.1); expect(p.words()).toBe("second");
    p.at(101.5); expect(p.words()).toBe("first"); // the guest went back
    p.s.choose("deu"); await flush(); p.at(101.6); expect(p.words()).toBe("1 pictures");
    p.s.choose(null); expect(p.words()).toBe(null);
  });
  it("takes them off when the channel forgets to, and when the picture is replaced", async () => {
    const p = await player({ "/a.json": one, "/z.json": { ...one, units: [[1, HOUR, text("left behind")]] } });
    p.s.choose("eng"); p.s.piece("/z.ts", 10); p.at(0); await flush();
    p.at(11); expect(p.words()).toBe("left behind");
    p.at(31); expect(p.words()).toBe(null);
    p.s.piece("/a.ts", 200); p.at(190); await flush(); p.at(201.5); expect(p.words()).toBe("first");
    p.s.clear(); expect(p.words()).toBe(null);
    p.at(201.6); expect(p.words()).toBe(null);
  });
  it("goes on after a piece without subtitles, a broken answer and the day the clock starts again", async () => {
    const top = 2 ** 33, p = await player({ "/bad.json": { nonsense: true }, "/w.json": { start: top - 90_000, tracks, units: [[1, 90_000, text("after midnight")]] } });
    p.s.choose("eng"); p.s.piece("/none.ts", 0); p.s.piece("/bad.ts", 4); p.s.piece("/w.ts", 8); p.at(0); await flush();
    p.at(9.5); expect(p.words()).toBe(null);
    p.at(10.1); expect(p.words()).toBe("after midnight");
  });
});
