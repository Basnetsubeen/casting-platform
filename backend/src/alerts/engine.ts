export type Severity = "critical" | "warning";
export type Condition = { key: string; kind: string; severity: Severity; title: string; detail: string; page: string; reading?: string };
export type CheckResult = { conditions: Condition[]; skipped: string[]; readings?: Map<string, string> };
export type OpenAlert = { id: string; key: string; openedAt: Date; clearedAt: Date | null };
export type Action =
  | { type: "open"; condition: Condition; openedAt: Date }
  | { type: "refresh"; id: string; condition: Condition }
  | { type: "clear"; id: string; at: Date }
  | { type: "reopen"; id: string; condition: Condition };

const NEEDED = 2;
const REOPEN_MS = 10 * 60_000;

type Count = { present: number; absent: number; goodReading?: string; reading?: string; firstSeen?: Date };

// Debounces readings into open/clear/reopen actions. Pure: callers apply the actions.
export class AlertEngine {
  private counts = new Map<string, Count>();

  step(result: CheckResult, alerts: OpenAlert[], now: Date): Action[] {
    const actions: Action[] = [];
    const open = new Map<string, OpenAlert>();
    const recent = new Map<string, OpenAlert>();
    for (const a of alerts) {
      if (!a.clearedAt) open.set(a.key, a);
      else if (now.getTime() - a.clearedAt.getTime() <= REOPEN_MS) {
        const prev = recent.get(a.key);
        if (!prev || prev.clearedAt! < a.clearedAt) recent.set(a.key, a);
      }
    }
    // A missing probe can skip the whole lineup. Index the prefixes once,
    // so each open incident checks distinct lengths instead of every channel.
    const prefixes = new Set(result.skipped);
    const lengths = [...new Set(result.skipped.map(p => p.length))];
    const skipped = (key: string) => lengths.some(n => n <= key.length && prefixes.has(key.slice(0, n)));
    const present = new Set<string>();

    for (const c of result.conditions) {
      if (skipped(c.key)) continue;
      present.add(c.key);
      const s = this.counts.get(c.key) ?? { present: 0, absent: 0 };
      this.counts.set(c.key, s);
      s.absent = 0;
      s.goodReading = undefined;
      if (c.reading === undefined || c.reading !== s.reading) {
        s.present++;
        s.reading = c.reading;
        s.firstSeen ??= now;
      }
      const o = open.get(c.key);
      if (o) actions.push({ type: "refresh", id: o.id, condition: c });
      else if (s.present >= NEEDED || ((c.key.startsWith("isolation:") || c.key.startsWith("cable:pair:")) && c.severity === "critical")) {
        const r = recent.get(c.key);
        actions.push(r ? { type: "reopen", id: r.id, condition: c } : { type: "open", condition: c, openedAt: s.firstSeen! });
      }
    }

    for (const key of new Set([...this.counts.keys(), ...open.keys()])) {
      if (present.has(key) || skipped(key)) continue;
      const s = this.counts.get(key) ?? { present: 0, absent: 0 };
      const reading = result.readings?.get(key);
      if (reading !== undefined && s.goodReading === reading) continue;
      s.goodReading = reading;
      s.absent++;
      s.present = 0;
      s.firstSeen = undefined;
      s.reading = undefined;
      const o = open.get(key);
      if (o && s.absent >= NEEDED) {
        actions.push({ type: "clear", id: o.id, at: now });
        this.counts.delete(key);
      } else if (!o) this.counts.delete(key); // a pending open that vanished starts over
      else this.counts.set(key, s);
    }
    return actions;
  }
}
