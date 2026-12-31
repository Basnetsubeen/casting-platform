type Period = { starts: number; seconds: number; days: number };
export type Audience = { key: string; name: string; current: Period; prior: Period };
export function mediaTrends(samples: Audience[]) {
  return samples
    .filter(
      ({ current, prior }) => [current, prior].every((s) => s.starts >= 20 && s.days >= 3) && prior.seconds > 0,
    )
    .map((r) => {
      const mean = r.current.seconds / r.current.starts,
        before = r.prior.seconds / r.prior.starts;
      return { ...r, mean, before, change: mean / before - 1, loss: before >= 300 && mean <= before / 2 };
    })
    .sort(
      (a, b) =>
        Number(b.loss) - Number(a.loss) || b.current.starts - a.current.starts || a.key.localeCompare(b.key),
    );
}
export function castAudience(rows: { apps: Record<string, [number, number]> }[]) {
  if (rows.length < 15) return [];
  const data = new Map<string, Audience>();
  for (const [i, row] of rows.slice(-15, -1).entries())
    for (const [name, [starts, seconds]] of Object.entries(row.apps)) {
      const entry = data.get(name) ?? {
        name,
        key: name,
        current: { starts: 0, seconds: 0, days: 0 },
        prior: { starts: 0, seconds: 0, days: 0 },
      };
      const period = i < 7 ? entry.prior : entry.current;
      period.starts += starts;
      period.seconds += seconds;
      if (starts) period.days++;
      data.set(name, entry);
    }
  return [...data.values()];
}
