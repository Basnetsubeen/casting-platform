/** Counts failed attempts per source (an IP) and blocks it after `max` in `windowMs`. */
// shortcut: in-memory, resets on restart; fine for one server.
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
    this.failures.set(key, [...this.recent(key, now), now]);
  }
}
