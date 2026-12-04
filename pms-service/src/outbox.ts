import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { writeFile, rename } from "node:fs/promises";
import type { PmsEvent, PmsEventBody } from "./types.js";

// JSON-lines file; push is synchronous so an event is on disk before the caller continues.
export class Outbox {
  private events: PmsEvent[] = [];
  private seq = 0;

  constructor(private file: string, private cap = 10_000) {}

  async load(): Promise<void> {
    if (!existsSync(this.file)) return;
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as PmsEvent;
        this.events.push(e);
        this.seq = Math.max(this.seq, e.seq);
      } catch { /* torn last line from a crash: skip */ }
    }
    this.events = this.events.slice(-this.cap);
  }

  push(e: PmsEventBody): PmsEvent {
    const ev = { ...e, seq: ++this.seq, at: new Date().toISOString() } as PmsEvent;
    this.events.push(ev);
    if (this.events.length > this.cap) this.events.shift(); // file is trimmed on next ack/load
    appendFileSync(this.file, JSON.stringify(ev) + "\n");
    return ev;
  }

  after(seq: number, limit = 500): PmsEvent[] {
    return this.events.filter((e) => e.seq > seq).slice(0, limit);
  }

  async ack(seq: number): Promise<void> {
    this.events = this.events.filter((e) => e.seq > seq);
    const tmp = this.file + ".tmp";
    await writeFile(tmp, this.events.map((e) => JSON.stringify(e) + "\n").join(""));
    await rename(tmp, this.file);
  }
}
