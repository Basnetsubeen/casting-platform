/** Counts failed attempts per source (an IP) and blocks it after `max` in `windowMs`. */
// In-memory per server. Entries stay in order of their last failure.
export class AttemptLimiter {
  private readonly failures = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}

  private recent(key: string, now: number) {
    const list = (this.failures.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.failures.set(key, list);
    else this.failures.delete(key);
    return list;
  }
  blocked(key: string, now = Date.now()) {
    return this.recent(key, now).length >= this.max;
  }
  fail(key: string, now = Date.now()) {
    const entries = [...this.recent(key, now), now].slice(-this.max);
    this.failures.delete(key);
    for (const [source, times] of this.failures) {
      if (now - times[times.length - 1] < this.windowMs) break;
      this.failures.delete(source);
    }
    this.failures.set(key, entries);
  }
}
