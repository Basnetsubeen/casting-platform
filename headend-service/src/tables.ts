// Reads the engine's own XML: PAT, PMT, SDT and NIT as they arrive, and its answers about packets and programmes.
export type Tag = { name: string; attrs: Record<string, string>; close: boolean; self: boolean };
const entity: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, n: string) => entity[n]).replace(/\p{Cc}+/gu, " ").trim();

export function* tags(xml: string): Generator<Tag> {
  for (const m of xml.matchAll(/<(\/?)([A-Z_0-9]+)((?:\s+\w+="[^"]*")*)\s*(\/?)>/gi)) {
    const attrs: Record<string, string> = {};
    for (const a of m[3].matchAll(/(\w+)="([^"]*)"/g)) attrs[a[1]] = decode(a[2]);
    yield { close: m[1] === "/", name: m[2], attrs, self: m[4] === "/" };
  }
}

export type Video = "h264" | "h265" | "mpeg2" | "other";
export type Found = {
  sid: number; name: string; provider: string; kind: "TV" | "RADIO" | "DATA"; scrambled: boolean;
  video: Video | null; audio: string[]; number: number | null; pids: number[]; pmtPid: number;
};
export type Mux = { networkId: number | null; streamId: number | null; networkName: string | null; services: Found[]; others: Other[] };
export type Other = { system: "DVBT" | "DVBC" | "DVBS" | "DVBS2"; frequency: number; bandwidth?: 6 | 7 | 8; symbolRate?: number; polarisation?: "H" | "V" | "L" | "R" };

const VIDEO: Record<number, Video> = { 0x01: "mpeg2", 0x02: "mpeg2", 0x10: "other", 0x1b: "h264", 0x24: "h265" };
const AUDIO: Record<number, string> = { 0x03: "MPEG", 0x04: "MPEG", 0x0f: "AAC", 0x11: "AAC", 0x81: "AC-3", 0x87: "E-AC-3" };
const RADIO = new Set([0x02, 0x0a]);
const TV = new Set([0x01, 0x11, 0x16, 0x19, 0x1f, 0x20]);

/** Keeps the latest copy of each table. */
export class Tables {
  private pat = new Map<number, number>();
  private pmt = new Map<number, { video: Video | null; audio: string[]; pids: number[]; ca: boolean }>();
  private sdt = new Map<number, { name: string; provider: string; type: number; ca: boolean }>();
  private lcn = new Map<number, number>();
  private others: Other[] = [];
  private ids: { networkId: number | null; streamId: number | null; networkName: string | null } = { networkId: null, streamId: null, networkName: null };

  /** One line of engine output that holds a whole table. */
  table(line: string): void {
    const list = [...tags(line)];
    const first = list[0];
    if (!first) return;
    if (first.name === "PAT") {
      this.ids.streamId = +first.attrs.tsid;
      this.pat = new Map(list.filter((t) => t.name === "PROGRAM" && +t.attrs.number > 0).map((t) => [+t.attrs.number, +t.attrs.pid]));
      for (const sid of this.pmt.keys()) if (!this.pat.has(sid)) this.pmt.delete(sid);
    } else if (first.name === "PMT") {
      const out = { video: null as Video | null, audio: [] as string[], pids: [] as number[], ca: false };
      let stream = -1; let known = false;
      for (const t of list) {
        if (t.name === "ES" && !t.close) {
          stream = Number(t.attrs.streamtype); known = false;
          out.pids.push(+t.attrs.pid);
          if (stream in VIDEO) out.video ??= VIDEO[stream];
          else if (stream in AUDIO) out.audio.push(AUDIO[stream]);
        } else if (t.name === "CA_DESC") out.ca = true;
        else if (t.name === "DESC" && stream === 0x06 && !known) {
          const audio = { "0x6a": "AC-3", "0x7a": "E-AC-3", "0x7b": "DTS", "0x7c": "AAC" }[t.attrs.id];
          if (audio) { out.audio.push(audio); known = true; }
        }
      }
      this.pmt.set(+first.attrs.program, { ...out, audio: [...new Set(out.audio)] });
    } else if (first.name === "SDT") {
      let sid = 0; const next: Tables["sdt"] = new Map();
      for (const t of list) {
        if (t.name === "SERVICE" && !t.close) { sid = +t.attrs.sid; next.set(sid, { name: "", provider: "", type: 0, ca: t.attrs.free_CA === "1" }); }
        else if (t.name === "SERVICE_DESC") Object.assign(next.get(sid) ?? {}, { name: t.attrs.service ?? "", provider: t.attrs.provider ?? "", type: Number(t.attrs.type) });
        else if (t.name === "SDT" && t.attrs.onid) this.ids.networkId = +t.attrs.onid;
      }
      this.sdt = next;
    } else if (first.name === "NIT") {
      this.lcn.clear(); this.others = [];
      for (const t of list) {
        const a = t.attrs;
        if (t.name === "NETWORK_NAME_DESC") this.ids.networkName = a.networkname || null;
        // Channel numbers (NorDig, EACEM and Australian lists share this layout): service id, then 10 bits of number.
        else if (t.name === "DESC" && a.id === "0x83") for (let i = 0; i + 8 <= (a.value ?? "").length; i += 8) {
          const n = parseInt(a.value.slice(i + 4, i + 8), 16) & 0x3ff;
          if (n) this.lcn.set(parseInt(a.value.slice(i, i + 4), 16), n);
        } else if (t.name === "TERRESTRIAL_DESC" && +a.frequency < 1_000_000_000) this.others.push({ system: "DVBT", frequency: Math.round(+a.frequency / 1000), bandwidth: ([6, 7].includes(+a.bandwidth) ? +a.bandwidth : 8) as 6 | 7 | 8 });
        else if (t.name === "CABLE_DESC") this.others.push({ system: "DVBC", frequency: Math.round(+a.frequency / 1000), symbolRate: +a.symbolrate });
        else if (t.name === "SATELLITE_DESC") {
          const m = /^(\d+)([HVLR])$/.exec(a.frequency ?? "");
          if (m) this.others.push({ system: a.s2 === "1" ? "DVBS2" : "DVBS", frequency: +m[1], polarisation: m[2] as "H", symbolRate: +a.symbolrate });
        }
      }
    }
  }

  view(): Mux {
    return { ...this.ids, others: this.others, services: [...this.pat].map(([sid, pmtPid]): Found => {
      const p = this.pmt.get(sid), s = this.sdt.get(sid);
      const kind = s && RADIO.has(s.type) ? "RADIO" : s && TV.has(s.type) && !(p && !p.video && p.audio.length) ? "TV" : p?.video ? "TV" : p?.audio.length ? "RADIO" : "DATA";
      return { sid, pmtPid, name: s?.name || `Service ${sid}`, provider: s?.provider ?? "", kind, scrambled: !!(s?.ca || p?.ca), video: p?.video ?? null, audio: p?.audio ?? [], number: this.lcn.get(sid) ?? null, pids: p?.pids ?? [] };
    }).sort((a, b) => (a.number ?? 9999) - (b.number ?? 9999) || a.sid - b.sid) };
  }
}

export type Pid = { packets: number; continuity: number; transport: number; scrambled: number; bytes: number; seenMs: number };
export function readPids(xml: string): Map<number, Pid> {
  const out = new Map<number, Pid>();
  for (const { name, attrs: a } of tags(xml)) if (name === "PID" && a.pid) out.set(+a.pid, { packets: +a.packn, continuity: +a.ccerr, transport: +a.tserr, scrambled: +a.scramble, bytes: +a.Bps, seenMs: +a.seen / 1000 });
  return out;
}

export type Programme = { startsAt: string; endsAt: string; title: string; description: string | null; age: number | null };
/** Programmes from the broadcast guide. Undated and empty entries, which some networks send as padding, are left out. */
export function readGuide(xml: string): Programme[] {
  const out = new Map<string, Programme>();
  let at: { start: number; end: number; title: string; text: string; extra: string; age: number | null } | null = null;
  for (const t of tags(xml)) {
    if (t.name === "EVENT") {
      if (t.close) {
        if (at?.title) out.set(String(at.start), { startsAt: new Date(at.start).toISOString(), endsAt: new Date(at.end).toISOString(), title: at.title.slice(0, 200), description: (at.extra || at.text).slice(0, 500) || null, age: at.age });
        at = null;
      } else {
        const start = +t.attrs.start_time * 1000, length = +t.attrs.duration * 1000;
        at = start > 0 && length > 0 && length <= 86_400_000 ? { start, end: start + length, title: "", text: "", extra: "", age: null } : null;
      }
    } else if (at && t.name === "SHORT_EVENT_DESC" && !at.title) { at.title = t.attrs.event_name ?? ""; at.text = t.attrs.text ?? ""; }
    else if (at && t.name === "EXTENDED_EVENT_DESC" && !t.close) at.extra += t.attrs.text ?? "";
    else if (at && t.name === "PARENTAL_RATING_DESC") { const r = +t.attrs.rating; if (r >= 1 && r <= 15) at.age = r + 3; }
  }
  return [...out.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
