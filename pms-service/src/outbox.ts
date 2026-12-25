import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { PmsEvent, PmsEventBody } from "./types.js";

// JSON-lines file; push is synchronous so an event is on disk before the caller continues.
// A rewrite starts with a {"hw":N} header so the sequence survives when every event is acked.
export class Outbox {
  private events: PmsEvent[] = [];
  private seq = 0;
  private fileEvents = 0; // event lines in the file, acked or dropped ones included

  constructor(private file: string, private cap = 10_000) {}

  async load(): Promise<void> {
    if (!existsSync(this.file)) return;
    const text = readFileSync(this.file, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        if (typeof o.hw === "number" && !o.type) { this.seq = Math.max(this.seq, o.hw); continue; }
        this.events.push(o as PmsEvent);
        this.fileEvents++;
        this.seq = Math.max(this.seq, o.seq);
      } catch { /* torn last line from a crash: skip */ }
    }
    this.events = this.events.slice(-this.cap);
    if (text && !text.endsWith("\n")) this.rewrite(); // else the next push would glue onto the fragment
  }

  push(e: PmsEventBody): PmsEvent {
    const ev = { ...e, seq: this.seq + 1, at: new Date().toISOString() } as PmsEvent;
    appendFileSync(this.file, JSON.stringify(ev) + "\n", { flush: true }); // disk first: if it throws, memory is unchanged
    this.seq = ev.seq;
    this.fileEvents++;
    this.events.push(ev);
    if (this.events.length > this.cap) this.events.shift();
    // Trim the file at 2×cap, not on every push: with the backend down an OHIP snapshot every poll
    // would otherwise rewrite the whole file each event. The event is already on disk, so a failed
    // trim is retried on the next push/ack instead of failing this push.
    if (this.fileEvents > 2 * this.cap) {
      try { this.rewrite(); } catch { /* retried later */ }
    }
    return ev;
  }

  /** Highest sequence ever issued; the backend uses it to notice a reset outbox. */
  get hw(): number {
    return this.seq;
  }

  after(seq: number, limit = 500): PmsEvent[] {
    return this.events.filter((e) => e.seq > seq).slice(0, limit);
  }

  async ack(seq: number): Promise<void> {
    this.events = this.events.filter((e) => e.seq > seq);
    this.rewrite();
  }

  // Synchronous so a concurrent push cannot land in the old file and be lost by the rename.
  private rewrite(): void {
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify({ hw: this.seq }) + "\n" + this.events.map((e) => JSON.stringify(e) + "\n").join(""), { flush: true });
    renameSync(tmp, this.file);
    this.fileEvents = this.events.length;
  }
}
