import net from "node:net";
import type { Adapter, Charge, ChargeResult, Emit, LinkState, PmsGuest, PmsStatus } from "../types.js";
import { encode, FiasDecoder, fiasDate, type FiasRecord } from "./codec.js";

export type FiasConfig = { mode: "connect" | "listen"; host: string; port: number; keepAliveSec: number; charset: "utf-8" | "windows-1252" };

// Exact IFC8 link-description values are confirmed on site; keep them here.
const LD = { V: "1.0", IF: "TV" };
const GUEST_FIELDS = "RNG#GNGFGTGLGVGAGD";
const POSTING = "RNPTTAP#DATICTG#", ANSWER = "RNASP#DATICT";
const ANSWER_MS = 25_000;
// Answers that mean "not now". Everything else but OK is a refusal.
const LATER = new Set(["NA", "BY"]);
const stamp = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return { DA: p(d.getFullYear() % 100) + p(d.getMonth() + 1) + p(d.getDate()), TI: p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) };
};
const bare = (room: string) => room.trim().replace(/^0+(?=.)/, "");
const rec = (type: string, fields: Record<string, string> = {}): FiasRecord => ({ type, fields });

function handshake(charset: FiasConfig["charset"]): Buffer {
  const records = [
    rec("LD", { ...stamp(), "V#": LD.V, IF: LD.IF }),
    rec("LR", { RI: "GI", FL: GUEST_FIELDS }),
    rec("LR", { RI: "GO", FL: GUEST_FIELDS }),
    rec("LR", { RI: "GC", FL: GUEST_FIELDS + "RO" }),
    rec("LR", { RI: "PS", FL: POSTING }),
    rec("LR", { RI: "PA", FL: ANSWER }),
    rec("LA", { DA: "", TI: "" }),
  ];
  return Buffer.concat(records.map((r) => encode(r, charset)));
}

export class FiasAdapter implements Adapter {
  private state: LinkState = "off";
  private message: string | null = null;
  private lastEventAt: string | null = null;
  private lastResyncAt: string | null = null;
  private sock: net.Socket | null = null;
  private server: net.Server | null = null;
  private timer: NodeJS.Timeout | null = null; // reconnect timer
  private alive: NodeJS.Timeout | null = null; // keep-alive timer
  private missed = 0;
  private inResync = false;
  private stopped = true;
  private readonly asked = new Map<string, (r: ChargeResult) => void>();
  private readonly rooms = new Map<string, string>(); // how the PMS writes each room, such as "0101"
  private delay: number;
  private readonly backoff: [number, number];

  constructor(private cfg: FiasConfig, private emit: Emit, private opts: { backoffMs?: [number, number]; answerMs?: number } = {}) {
    this.backoff = opts.backoffMs ?? [2000, 60000];
    this.delay = this.backoff[0];
  }

  get listenPort(): number | null {
    const a = this.server?.address();
    return a && typeof a === "object" ? a.port : null;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.state = "connecting";
    if (this.cfg.mode === "listen") this.listen();
    else this.dial();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.sock?.destroy();
    this.detach(this.sock);
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
    this.state = "off";
    this.message = null;
  }

  status(): Omit<PmsStatus, "adapter"> {
    return { state: this.state, message: this.message, lastEventAt: this.lastEventAt, lastResyncAt: this.lastResyncAt };
  }

  resync(): void {
    if (this.state === "connected") this.sock?.write(encode(rec("DR"), this.cfg.charset));
  }

  /** One attempt. Once it is written, only an answer tells whether it is on the bill. */
  charge(c: Charge): Promise<ChargeResult> {
    const s = this.sock, key = String(c.number);
    if (this.state !== "connected" || !s) return Promise.resolve({ result: "unsent", message: "The PMS is not connected" });
    if (this.asked.has(key)) return Promise.resolve({ result: "unsure" });
    return new Promise((resolve) => {
      const done = (r: ChargeResult) => { clearTimeout(timer); this.asked.delete(key); resolve(r); };
      const timer = setTimeout(() => done({ result: "unsure", message: "The PMS did not answer" }), this.opts.answerMs ?? ANSWER_MS);
      this.asked.set(key, done);
      s.write(encode(rec("PS", { RN: this.rooms.get(bare(c.room)) ?? c.room, PT: "C", TA: String(c.amountCents), "P#": key, ...stamp(), CT: c.text, ...(c.reservationId ? { "G#": c.reservationId } : {}) }), this.cfg.charset));
    });
  }

  private target(): string {
    return `${this.cfg.host}:${this.cfg.port}`;
  }

  private dial(): void {
    this.timer = null;
    this.state = "connecting";
    const s = net.connect(this.cfg.port, this.cfg.host);
    this.sock = s;
    let opened = false;
    s.on("connect", () => { opened = true; this.attach(s); });
    s.on("error", () => { if (!opened) this.message = `Cannot reach IFC at ${this.target()}`; });
    s.on("close", () => {
      if (s !== this.sock) return;
      this.detach(s);
      if (this.stopped) return;
      this.state = opened ? "connecting" : "error";
      this.retry();
    });
  }

  private listen(): void {
    const srv = net.createServer((s) => {
      if (this.stopped) return void s.destroy();
      if (this.sock && this.sock !== s) { const old = this.sock; this.detach(old); old.destroy(); } // newest IFC wins
      this.sock = s;
      this.attach(s);
      s.on("close", () => {
        if (s !== this.sock) return;
        this.detach(s);
        if (!this.stopped) this.state = "connecting";
      });
    });
    srv.on("error", (e) => { this.state = "error"; this.message = `Cannot listen on port ${this.cfg.port}: ${e.message}`; });
    this.server = srv;
    srv.listen(this.cfg.port);
  }

  private retry(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => this.dial(), this.delay);
    this.delay = Math.min(this.delay * 2, this.backoff[1]);
  }

  private attach(s: net.Socket): void {
    const dec = new FiasDecoder(this.cfg.charset);
    this.state = "connected";
    this.message = null;
    this.delay = this.backoff[0];
    this.missed = 0;
    s.on("error", () => {});
    s.on("data", (d) => {
      this.missed = 0; // any record counts as alive
      for (const r of dec.push(d)) this.handle(s, r);
    });
    this.sendHandshake(s);
    const ms = this.cfg.keepAliveSec * 1000;
    this.alive = setInterval(() => {
      if (++this.missed >= 3) return s.destroy(); // close handler reconnects
      s.write(encode(rec("LA"), this.cfg.charset));
    }, ms);
  }

  private sendHandshake(s: net.Socket): void {
    s.write(handshake(this.cfg.charset));
    s.write(encode(rec("DR"), this.cfg.charset));
  }

  // Forget the socket; a half-done resync must never look complete.
  private detach(s: net.Socket | null): void {
    if (!s || s !== this.sock) return;
    this.sock = null;
    if (this.alive) clearInterval(this.alive);
    this.alive = null;
    for (const done of [...this.asked.values()]) done({ result: "unsure", message: "The connection was lost" });
    this.closeResync();
  }

  private closeResync(): void {
    if (!this.inResync) return;
    this.inResync = false;
    this.emit({ type: "resyncEnd", complete: false });
  }

  private handle(s: net.Socket, r: FiasRecord): void {
    const f = r.fields;
    const v = (k: string) => f[k]?.trim() || null;
    const guest = (): PmsGuest => ({ title: v("GT"), firstName: v("GF"), lastName: v("GN") ?? "", language: v("GL"), vip: v("GV") });
    const room = v("RN");
    if (room && r.type !== "PA") this.rooms.set(bare(room), room);
    const reservationId = v("G#") ?? "";
    const guestEvent = (e: Parameters<Emit>[0]) => { this.emit(e); this.lastEventAt = new Date().toISOString(); };
    try {
      switch (r.type) {
        case "LS": this.closeResync(); this.sendHandshake(s); break;
        case "PA": {
          const status = v("AS") ?? "", message = v("CT") ?? undefined;
          this.asked.get(v("P#") ?? "")?.(status === "OK" ? { result: "posted" } : LATER.has(status) ? { result: "unsent", message } : { result: "refused", message: message ?? `The PMS answered ${status || "nothing"}` });
          break;
        }
        case "DS": this.closeResync(); this.inResync = true; this.emit({ type: "resyncStart" }); break;
        case "DE":
          if (!this.inResync) break; // a stray DE must not look like an empty complete snapshot
          this.inResync = false;
          this.emit({ type: "resyncEnd", complete: true });
          this.lastResyncAt = new Date().toISOString();
          break;
        case "GI":
          if (room) guestEvent({ type: "checkIn", room, reservationId, guest: guest(), arrival: fiasDate(v("GA") ?? ""), departure: fiasDate(v("GD") ?? "") });
          break;
        case "GO":
          if (room) guestEvent({ type: "checkOut", room, reservationId });
          break;
        case "GC": {
          const old = v("RO");
          if (!room) break;
          if (old && old !== room) guestEvent({ type: "roomMove", fromRoom: old, toRoom: room, reservationId });
          else guestEvent({ type: "guestChange", room, reservationId, guest: guest() });
          break;
        }
      }
    } catch (e) {
      this.message = `Event handling failed: ${(e as Error).message}`;
    }
  }
}

export async function testFias(cfg: FiasConfig, timeoutMs: number): Promise<{ ok: boolean; message: string }> {
  return new Promise((resolve) => {
    let server: net.Server | null = null;
    let sock: net.Socket | null = null;
    const done = (ok: boolean, message: string) => {
      clearTimeout(t);
      sock?.destroy();
      server?.close();
      resolve({ ok, message });
    };
    const t = setTimeout(() => done(false, cfg.mode === "listen" ? `No IFC connected to port ${cfg.port}` : `No answer from IFC at ${cfg.host}:${cfg.port}`), timeoutMs);
    if (cfg.mode === "listen") {
      server = net.createServer((s) => { sock = s; s.on("error", () => {}); done(true, "IFC connected"); });
      server.on("error", (e) => done(false, `Cannot listen on port ${cfg.port}: ${e.message}`));
      server.listen(cfg.port);
      return;
    }
    const s = (sock = net.connect(cfg.port, cfg.host));
    const dec = new FiasDecoder(cfg.charset);
    s.on("connect", () => s.write(handshake(cfg.charset)));
    s.on("data", (d) => { if (dec.push(d).length) done(true, "IFC answered"); });
    s.on("error", () => done(false, `Cannot reach IFC at ${cfg.host}:${cfg.port}`));
  });
}
