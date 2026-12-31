import { Pictures, type PictureScreen } from "./pictures";
import { Teletext, type TextScreen } from "./teletext";
import type { Sound, SoundChoice } from "./types";
import "./subtitles.css";

export type Screen = TextScreen | PictureScreen | null;
/** What the appliance keeps beside a piece of the picture (iptv-hls/src/subtitle.ts). Times are ticks of 90 kHz on one clock. */
export type Piece = { start: number; tracks: { id: string; pid: number; kind: "teletext" | "dvb"; page: number; extra: number }[]; units: [number, number, string][] };
type Track = Piece["tracks"][number];
type Unit = { at: number; track: Track; data: Uint8Array };
type Decoder = { of: string; feed(data: Uint8Array): Screen | undefined };

const CLOCK = 2 ** 33;
const SETTLE = 0.25; // a page is often cleared and written again in two steps
const FORGOTTEN = 20; // seconds a line stays when nothing takes it off
const LOOK_BACK = 60; // what a decoder reads again after a jump, to know what is on the screen
const LOOK_AHEAD = 60;
const MOST_PIECES = 600;

async function load(url: string): Promise<Piece> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Piece;
}
const bytes = (text: string) => { const s = atob(text), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
const nameOf = (t: Track) => [t.id, t.kind, t.page, t.extra].join();

/** Shows the subtitles a guest chose with the picture on screen. It follows the picture's own time, so pausing and going back just work. */
export class Subtitles {
  private pieces = new Map<string, { at: number; asked?: true; units: Unit[] }>();
  private id: string | null = null;
  private decoder: Decoder | null = null;
  private done = -Infinity; // everything up to here has been read
  private screen: Screen = null;
  private since = 0;
  private shown: Screen = null;

  constructor(private readonly video: { readonly currentTime: number }, private readonly draw: (s: Screen) => void, private readonly get = load) {}

  /** A piece of the picture is ready to play from `at`. */
  piece(url: string, at: number): void {
    this.pieces.delete(url);
    this.pieces.set(url, { at, units: [] });
    if (this.pieces.size > MOST_PIECES) this.pieces.delete(this.pieces.keys().next().value!);
  }

  choose(id: string | null): void {
    this.id = id;
    this.again();
    this.show(null);
  }

  /** The picture is replaced: another channel, or a new start. */
  clear(): void {
    this.pieces.clear();
    this.again();
    this.show(null);
  }

  private again(): void { this.done = -Infinity; this.decoder = this.screen = null; }

  private ask(url: string, p: { at: number; asked?: true; units: Unit[] }): void {
    p.asked = true;
    // A piece without subtitles is normal, and the next one comes in a few seconds.
    void this.get(url.replace(/\.ts(?=$|\?)/, ".json")).then(({ start, tracks, units }) => {
      p.units = units.flatMap(([pid, pts, text]) => {
        let ticks = (pts - start) % CLOCK;
        if (ticks > CLOCK / 2) ticks -= CLOCK; else if (ticks < -CLOCK / 2) ticks += CLOCK;
        return tracks.filter((t) => t.pid === pid).map((track) => ({ at: p.at + ticks / 90_000, track, data: bytes(text) }));
      });
      if (p.units.some((u) => u.at <= this.done)) this.again(); // it came too late: read the last minute once more
    }).catch(() => {});
  }

  /** Several times a second. */
  tick(): void {
    if (!this.id) return;
    const now = this.video.currentTime;
    this.pieces.forEach((p, url) => { if (!p.asked && p.at > now - LOOK_BACK && p.at < now + LOOK_AHEAD) this.ask(url, p); });
    if (now < this.done) this.again();
    const from = Math.max(this.done, now - LOOK_BACK), due: Unit[] = [];
    this.pieces.forEach((p) => p.units.forEach((u) => { if (u.track.id === this.id && u.at > from && u.at <= now) due.push(u); }));
    due.sort((a, b) => a.at - b.at).forEach((u) => {
      const of = nameOf(u.track);
      if (this.decoder?.of !== of) {
        const d = u.track.kind === "dvb" ? new Pictures(u.track.page, u.track.extra) : new Teletext(u.track.page, u.track.id.slice(0, 3));
        this.decoder = { of, feed: (data) => d.feed(data) };
      }
      const next = this.decoder.feed(u.data);
      if (next) { this.screen = next; this.since = u.at; }
    });
    this.done = now;
    const s = this.screen, age = now - this.since;
    if (s && !(s.kind === "text" ? s.rows : s.items).length) { if (age >= SETTLE) this.show(null); }
    else this.show(s && age < ((s.kind === "pictures" && s.seconds) || FORGOTTEN) ? s : null);
  }

  private show(s: Screen): void {
    if (s === this.shown) return;
    this.shown = s;
    this.draw(s);
  }
}

const KEY = "live.subtitles", OFF: Sound = { id: "off", name: "Off" };
const wanted = () => { try { return sessionStorage.getItem(KEY) ?? OFF.id; } catch { return OFF.id; } };
// The usual colours of the speakers, a little softer than pure ones.
const COLORS = ["#000", "#ff6b6b", "#5dff7f", "#ffff5c", "#8fa8ff", "#ff7dff", "#5cffff", "#fff"];

/** The subtitles over one video: the languages a guest can choose, and the words themselves. */
export class SubtitleLayer implements SoundChoice {
  private readonly box = document.createElement("div");
  private readonly words: Subtitles;
  private list: Sound[] = [];
  private now = OFF.id;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly video: HTMLVideoElement) {
    this.box.className = "live-subtitles";
    this.box.setAttribute("aria-hidden", "true"); // the same words are being spoken
    this.words = new Subtitles(video, (s) => this.draw(s));
  }

  /** What this channel sends. Another picture starts from here. */
  offer(list: Sound[]): void {
    this.words.clear();
    this.list = list;
    // The browser's own full screen would leave the words behind.
    if (list.length && document.fullscreenEnabled) this.video.setAttribute("controlsList", "nofullscreen"); else this.video.removeAttribute("controlsList");
    const want = wanted();
    this.now = (list.find((s) => s.id === want) ?? list.find((s) => s.id.slice(0, 3) === want.slice(0, 3)) ?? OFF).id;
    this.start();
  }
  piece(url: string, at: number): void { this.words.piece(url, at); }

  read() { return this.list.length ? { list: [OFF, ...this.list], now: this.now } : null; }
  choose(id: string): void {
    if (!this.read()?.list.some((s) => s.id === id)) return;
    this.now = id;
    try { sessionStorage.setItem(KEY, id); } catch { /* this channel only */ }
    this.start();
  }
  remove(): void { clearInterval(this.timer); this.box.remove(); }

  private start(): void {
    clearInterval(this.timer);
    const on = this.now !== OFF.id;
    this.words.choose(on ? this.now : null);
    if (!on) return;
    this.video.after(this.box);
    this.timer = setInterval(() => { this.words.tick(); if (this.box.firstChild) this.fit(); }, 100);
  }

  /** Over the picture itself, not over the black beside it. */
  private fit(): void {
    const v = this.video, fixed = !v.offsetParent, r = fixed ? v.getBoundingClientRect() : { left: v.offsetLeft, top: v.offsetTop, width: v.offsetWidth, height: v.offsetHeight };
    const scale = Math.min(r.width / (v.videoWidth || r.width), r.height / (v.videoHeight || r.height)), w = v.videoWidth ? v.videoWidth * scale : r.width, h = v.videoHeight ? v.videoHeight * scale : r.height;
    this.box.style.cssText = `position:${fixed ? "fixed" : "absolute"};left:${r.left + (r.width - w) / 2}px;top:${r.top + (r.height - h) / 2}px;width:${w}px;height:${h}px;--line:${h / 25}px`;
  }

  private draw(s: Screen): void {
    this.box.replaceChildren(...(!s ? [] : s.kind === "text" ? this.lines(s) : s.items.map((i) => {
      const c = document.createElement("canvas");
      c.width = i.w; c.height = i.h;
      c.getContext("2d")?.putImageData(new ImageData(i.rgba, i.w, i.h), 0, 0);
      c.style.cssText = `left:${(i.x / s.width) * 100}%;top:${(i.y / s.height) * 100}%;width:${(i.w / s.width) * 100}%;height:${(i.h / s.height) * 100}%`;
      return c;
    })));
    if (s) this.fit();
  }

  private lines({ rows }: TextScreen): HTMLElement[] {
    // Subtitles are nearly always two rows high. Lines right below each other have to be smaller.
    const high = rows.some((r, i) => i && r.row - rows[i - 1].row < 2) ? 1 : 2;
    return rows.map((r) => {
      const p = document.createElement("p");
      p.style.cssText = `top:${r.row * 4}%;left:${((r.left + r.right) / 80) * 100}%;height:calc(var(--line) * ${high});line-height:calc(var(--line) * ${high});font-size:calc(var(--line) * ${high * 0.74})`;
      p.append(...r.spans.map((v) => { const e = document.createElement("span"); e.textContent = v.text; e.style.color = COLORS[v.color]; return e; }));
      return p;
    });
  }
}
