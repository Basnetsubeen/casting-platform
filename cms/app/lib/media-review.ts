import type { RoomQuality } from "./cast-quality";

// The receiver service emits 14 ordered hotel-local buckets ending today.
// Drop today's partial bucket and compare two complete six-day periods.
export function compareDrops(days: RoomQuality["days"]) {
  if (days.length !== 14) return null;
  const dates = days.map(d => Date.parse(d.day + "T00:00:00Z"));
  if (dates.some((t,i) => !Number.isFinite(t) || (i && t - dates[i-1] !== 86400000))) return null;
  const period = (start: number) => {
    const sample = days.slice(start, start+6);
    if (sample.some(d => !Number.isFinite(d.hours) || d.hours < 0 || !Number.isSafeInteger(d.cuts) || d.cuts < 0)) return null;
    const hours = sample.reduce((n,d) => n + d.hours, 0);
    const cuts = sample.reduce((n,d) => n + d.cuts, 0);
    return hours >= 3 && sample.filter(d => d.hours > 0).length >= 2 ? { hours, cuts, rate: cuts / hours } : null;
  };
  const previous = period(1), recent = period(7);
  if (!previous || !recent) return null;
  const change = recent.rate - previous.rate;
  return { previous, recent, change, rising: recent.cuts >= 3 && change >= 0.25 && recent.rate >= previous.rate * 2 };
}

type Feed = { id: string; number: number; name: string; source: string; backupSource: string | null };

function endpoint(raw: string) {
  try {
    const u = new URL(raw);
    if (!u.hostname) return;
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    const multicast = u.protocol === "udp:" || u.protocol === "rtp:";
    return { host, key: multicast ? "group:" + host + ":" + u.port : u.protocol + "//" + host + ":" + u.port + u.pathname + u.search };
  } catch { return; }
}

export function feedRisk(c: Pick<Feed,"source"|"backupSource">) {
  if (!c.backupSource) return "No backup";
  const main = endpoint(c.source), alt = endpoint(c.backupSource);
  if (!main || !alt) return "Check address";
  if (main.key === alt.key) return "Same endpoint";
  if (main.host === alt.host) return "Same host or group";
  return null;
}

// Index once per lineup. Bound the warnings per row even for a large bad import.
export function channelWarnings(rows: Feed[]) {
  const names = new Map<string, number[]>(), feeds = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, key: string, num: number) => {
    const group = map.get(key) ?? [];
    group.push(num);
    map.set(key, group);
  };
  const keys = rows.map(c => {
    const name = c.name.trim().toLowerCase();
    const addresses = [...new Set([c.source, c.backupSource].filter((v): v is string => !!v).map(v => endpoint(v)?.key ?? v))];
    add(names, name, c.number);
    for (const addr of addresses) add(feeds, addr, c.number);
    return { c, name, addresses };
  });
  return new Map(keys.map(({c, name, addresses}) => {
    const messages: string[] = [];
    const note = (label: string, group: number[]) => {
      if (group.length < 2) return;
      const others = group.slice(0,4).filter(n => n !== c.number).slice(0,3);
      messages.push(label + " " + others.join(", ") + (group.length > 4 ? " and " + (group.length-4) + " more" : ""));
    };
    note("Same name as channel", names.get(name)!);
    for (const addr of addresses) note("Same address as channel", feeds.get(addr)!);
    return [c.id, [...new Set(messages)]];
  }));
}
