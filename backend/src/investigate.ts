/**
 * Finds what the faults in this hotel have in common, and says how sure it is.
 * It only reads. It runs in the hotel, so it also works while the internet is down.
 */
export type Thing = {
  id: string; name: string; kind: "cast" | "tv"; room: string | null; mac: string | null; network: string | null; model: string | null; firmware: string | null;
  status: "online" | "degraded" | "offline" | "unknown"; /** When it last answered. */ since: number | null; wifi: number | null; playing: boolean; /** Ids of checks that fail. */ failing: string[];
};
export type Place = { equipment: string; name: string; port: string; label: string; through?: string };
export type Gear = { id: string; name: string; kind: string; status: string; since: number | null; issues: string[] };
export type Link = { from: string; port: string; to: string | null; name: string };
export type Line = { id: string; name: string; state: "up" | "slow" | "down" | "unknown"; lost: number | null; ms: number | null; usual: number | null };
/** A wired device that is plugged in at another room than it is set up for. */
export type Misplaced = { device: string; seems: string; by: "label" | "usual"; equipment: string; name: string; socket: string; since: number };
export type AlertRow = { id: string; kind: string; severity: string; title: string; detail: string; at: number; page: string };
export type Change = { id: string; at: number; what: string; target?: string | null; by?: string };
/** Null means it couldn't be read, or this person may not see it. It never means healthy. */
export type Facts = {
  now: number; devices: Thing[] | null; where: Record<string, Place> | null; equipment: { items: Gear[]; links: Link[] } | null; networks: Record<string, string>;
  lines: Line[] | null; alerts: AlertRow[] | null; before: Change[] | null; places?: Misplaced[] | null;
};

export type Level = "critical" | "high" | "medium" | "low";
export type Sure = "certain" | "likely" | "possible";
export type Step = { text: string; do?: { act: "check" | "restart"; ids: string[] }; href?: string };
export type Case = {
  id: string; kind: "line" | "equipment" | "socket" | "network" | "firmware" | "model" | "floor" | "wifi" | "fault" | "single" | "place" | "channels" | "repair" | "gear" | "alert";
  product: "gateway" | "casting" | "tv" | "security" | "system"; level: Level; title: string; sure: Sure; why: string[]; /** What was looked at and is not the cause. */ not: string[];
  devices: string[]; rooms: string[]; since: number | null; steps: Step[]; changes: Change[]; /** How many separate problems this one cause accounts for. */ explains: number;
};
export type Findings = { cases: Case[]; problems: number; quiet: number; missing: string[] };
export type Hop = { kind: "internet" | "gateway" | "equipment" | "ap" | "device"; id?: string; name: string; note: string; state: "ok" | "warn" | "bad" | "none" };

const MIN = 60_000, TOGETHER = 3 * MIN, BEFORE = 20 * MIN, FEW = 3;
const RANK: Record<Level, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const many = (n: number, one: string, more = one + "s") => `${n.toLocaleString("en")} ${n === 1 ? one : more}`;
const list = (names: string[], most = 4) => { const n = names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} more`] : names; return n.length < 2 ? n.join("") : n.slice(0, -1).join(", ") + " and " + n.at(-1); };
const unique = <T,>(v: T[]) => [...new Set(v)];
const inOrder = (rooms: (string | null)[]) => unique(rooms.filter((r): r is string => !!r)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
const floorOf = (room: string | null) => { const n = /^(\d{3,5})[A-Za-z]?$/.exec(room ?? "")?.[1]; return n ? Math.floor(Number(n) / 100) : null; };
const noun = (d: Thing[]) => many(d.length, d.every((x) => x.kind === "cast") ? "Chromecast" : d.every((x) => x.kind === "tv") ? "TV" : "device");
const earliest = (d: Thing[]) => { const t = d.flatMap((x) => (x.since === null ? [] : [x.since])); return t.length ? Math.min(...t) : null; };
const together = (d: Thing[]) => { const t = d.map((x) => x.since); return d.length > 1 && t.every((v): v is number => v !== null) && Math.max(...t) - Math.min(...t) <= TOGETHER; };
const productOf = (d: Thing[]): Case["product"] => (d.every((x) => x.kind === "tv") ? "tv" : "casting");
const gearPage = (id: string) => "/network/equipment?id=" + encodeURIComponent(id);
const check = (d: Thing[]): Step => ({ text: "Check them again now, in case they are already back.", do: { act: "check", ids: d.map((x) => x.id) } });
/** Only something that still answers can be told to restart, and never while a guest is casting. */
const restart = (d: Thing[]): Step[] => {
  const ids = d.filter((x) => x.kind === "cast" && x.status === "degraded" && !x.playing).map((x) => x.id);
  return ids.length ? [{ text: `Restart ${many(ids.length, "Chromecast")}. The picture is gone for about a minute.${ids.length < d.length ? " Any that a guest is using are left alone." : ""}`, do: { act: "restart", ids } }] : [];
};

/** One thing the devices may share. The most exact comes first, and wins when two explain the same devices. */
type Trait = { kind: "socket" | "equipment" | "network" | "firmware" | "model" | "floor"; of: (d: Thing) => string | null; label: (d: Thing) => string; alike?: boolean };
function traits(f: Facts): Trait[] {
  const at = (d: Thing) => (d.mac ? f.where?.[d.mac] : undefined);
  return [
    { kind: "socket", of: (d) => { const p = at(d); return p ? p.equipment + "/" + p.port : null; }, label: (d) => { const p = at(d)!; return p.through ? "behind " + p.through : `on socket ${p.port} of ${p.name}`; } },
    { kind: "equipment", of: (d) => at(d)?.equipment ?? null, label: (d) => "on " + at(d)!.name },
    { kind: "network", of: (d) => d.network, label: (d) => "on the network " + (f.networks[d.network!] ?? d.network) },
    { kind: "firmware", of: (d) => d.firmware, label: (d) => "on firmware " + d.firmware, alike: true },
    { kind: "model", of: (d) => d.model, label: (d) => "of the model " + d.model, alike: true },
    { kind: "floor", of: (d) => { const n = floorOf(d.room); return n === null ? null : String(n); }, label: (d) => "on floor " + floorOf(d.room) },
  ];
}
type Shared = { trait: Trait; bad: Thing[]; all: Thing[]; others: Thing[]; otherBad: number; label: string; score: number };

/** The trait that separates the faulty devices from the rest best. Null when nothing clearly does. */
function shared(f: Facts, bad: Thing[], every: Thing[]): Shared | null {
  const isBad = new Set(bad), found: Shared[] = [];
  for (const trait of traits(f)) {
    const groups = new Map<string, Thing[]>();
    for (const d of bad) { const v = trait.of(d); if (v !== null) { const k = trait.alike ? d.kind + v : v; groups.set(k, [...(groups.get(k) ?? []), d]); } }
    for (const own of groups.values()) {
      if (own.length < FEW) continue;
      const value = trait.of(own[0]), pool = trait.alike ? every.filter((d) => d.kind === own[0].kind) : every;
      const all = pool.filter((d) => trait.of(d) === value), others = pool.filter((d) => trait.of(d) !== value), otherBad = others.filter((d) => isBad.has(d)).length;
      // With nothing to compare against, a shared trait proves nothing.
      const inside = own.length / all.length, outside = others.length ? otherBad / others.length : 1;
      if (inside < 0.6 || inside - outside < 0.5) continue;
      found.push({ trait, bad: own, all, others, otherBad, label: trait.label(own[0]), score: own.length * (inside - outside) });
    }
  }
  return found.reduce<Shared | null>((best, s) => (!best || s.score > best.score * 1.001 ? s : best), null);
}

function stepsFor(s: Shared, f: Facts): Step[] {
  const p = f.where?.[s.bad[0].mac ?? ""];
  switch (s.trait.kind) {
    case "socket": return [{ text: `Look at socket ${p!.port} on ${p!.name}${p!.through ? `, and at ${p!.through} behind it. Check that it has power` : ""}.`, href: gearPage(p!.equipment) }];
    case "equipment": return [{ text: `${p!.name} answers, but its devices don’t. Compare its network settings with a switch that works.`, href: gearPage(p!.equipment) }];
    case "network": return [{ text: "Check this network’s DHCP and VLAN, and what changed on it.", href: "/network/networks" }, { text: "Test it from this server.", href: "/network/tools" }];
    case "firmware": return [{ text: "Compare with a device on the version that works, and hold this version back until it is clear.", href: "/iptv/models" }];
    case "model": return [{ text: "Compare one of these with another model in the same room.", href: "/iptv/models" }];
    case "floor": return [{ text: `Check the switch cupboard and power for floor ${floorOf(s.bad[0].room)}.` }, { text: "Add that floor’s switch, so the socket can be named next time.", href: "/network/equipment" }];
  }
}

function ruledOut(f: Facts, used?: Shared): string[] {
  const out: string[] = [], items = f.equipment?.items ?? [];
  if (f.lines?.length && f.lines.every((l) => l.state === "up")) out.push(f.lines.length === 1 ? `The internet line ${f.lines[0].name} works.` : `${f.lines.length === 2 ? "Both" : "All " + f.lines.length} internet lines work.`);
  const p = used && f.where?.[used.bad[0].mac ?? ""], own = p && items.find((i) => i.id === p.equipment);
  if (used?.trait.kind === "socket" && own?.status === "online") out.push(`${own.name} still answers.`);
  else if (items.length && items.every((i) => i.status === "online")) out.push("Every switch and access point answers.");
  return out;
}

export function investigate(f: Facts): Findings {
  const cases: Case[] = [], every = f.devices ?? [], seen = new Set<string>();
  const add = ({ key, own = [], ...rest }: Omit<Case, "id" | "changes" | "devices" | "rooms"> & { key: string; own?: Thing[] }) => {
    own.forEach((d) => seen.add(d.id));
    // A change can only have caused what came after it.
    const changes = rest.since === null ? [] : (f.before ?? []).filter((b) => b.at <= rest.since! && rest.since! - b.at <= BEFORE);
    cases.push({ ...rest, id: rest.kind + ":" + key, devices: own.map((d) => d.id), rooms: inOrder(own.map((d) => d.room)), changes });
  };

  for (const l of f.lines ?? []) {
    const rest = f.lines!.filter((x) => x !== l && x.state === "up"), about = { key: l.id, kind: "line", product: "gateway", since: null, explains: 1, not: [] } as const;
    if (l.state === "down") add({ ...about, not: [], level: rest.length ? "high" : "critical", title: l.name + " stopped working", sure: "certain",
      why: [`${Math.round(l.lost ?? 100)}% of the checks on it failed in the last five minutes.`, rest.length ? `${list(rest.map((x) => x.name))} still ${rest.length === 1 ? "works" : "work"}, so guests stay online.` : "No other line works, so guests have no internet."],
      steps: [{ text: "Check the cable and the provider’s box for this line.", href: "/network/lines" }, { text: "If the box has power and the fault stays, call the provider." }] });
    else if (l.state === "slow") add({ ...about, not: [], level: "medium", title: l.name + " is struggling", sure: "likely",
      why: [`${l.ms === null ? "It gives no time" : `It answers in ${Math.round(l.ms)} ms${l.usual ? `, usually ${Math.round(l.usual)} ms` : ""}`}, with ${Math.round((l.lost ?? 0) * 10) / 10}% lost.`],
      steps: [{ text: "See what uses the line now.", href: "/security/traffic" }, { text: "Run a speed test.", href: "/network/lines" }] });
  }

  // Equipment that stopped takes everything behind it along. Only the first one in the chain is a cause.
  const items = f.equipment?.items ?? [], links = f.equipment?.links ?? [], down = new Map(items.filter((i) => i.status === "offline").map((i) => [i.id, i])), next = (id: string) => beside(links, id);
  const taken = new Set<string>(), hangsOnLive = (id: string) => Number(next(id).some((n) => !down.has(n)));
  for (const id of [...down.keys()].sort((a, b) => hangsOnLive(b) - hangsOnLive(a) || next(b).length - next(a).length)) {
    if (taken.has(id)) continue;
    const group = [id];
    taken.add(id);
    for (const g of group) for (const n of next(g)) if (down.has(n) && !taken.has(n)) { taken.add(n); group.push(n); }
    const root = down.get(id)!, others = group.slice(1).map((g) => down.get(g)!.name), behind = every.filter((d) => group.includes(f.where?.[d.mac ?? ""]?.equipment ?? ""));
    const lost = behind.filter((d) => d.status === "offline"), alive = behind.filter((d) => d.status === "online" || d.status === "degraded"), silent = alive.length > lost.length;
    const up = links.find((l) => l.to === id && !down.has(l.from)), upper = up && items.find((i) => i.id === up.from);
    add({ key: id, kind: "equipment", product: "gateway", own: silent ? [] : lost, level: silent ? "medium" : lost.length >= 10 ? "critical" : "high", sure: silent ? "likely" : "certain", since: root.since, explains: group.length + (silent ? 0 : lost.length),
      title: silent ? `${root.name} doesn’t answer, but still carries traffic` : root.name + " stopped answering",
      why: [silent ? `${alive.length} of the ${many(behind.length, "device")} behind it still answer, so only its management is unreachable.`
        : lost.length ? `${lost.length === behind.length ? "All " : ""}${many(lost.length, "device")} behind it ${lost.length === 1 ? "is" : "are"} offline${lost.length < behind.length ? `, out of ${behind.length}` : ""}.` : "It missed several checks in a row.",
      ...(others.length ? [`${list(others)} ${others.length === 1 ? "hangs" : "hang"} on it, and stopped too.`] : []), ...(upper ? [`${upper.name}, which it is plugged into, still answers.`] : [])],
      not: ruledOut(f),
      steps: [{ text: upper ? `Check the cable in ${up!.port ? up!.port + " on " : ""}${upper.name}, and that ${root.name} has power.` : `Check that ${root.name} has power, and the cable to it.`, href: gearPage(id) }, ...(lost.length && !silent ? [check(lost)] : [])] });
  }

  const offline = () => every.filter((d) => d.status === "offline" && !seen.has(d.id));
  for (let s = shared(f, offline(), every); s; s = shared(f, offline(), every)) {
    const n = s.bad.length, same = together(s.bad), kinds = s.trait.alike, what = !kinds ? "devices" : s.bad[0].kind === "cast" ? "Chromecasts" : "TVs";
    add({ key: s.trait.of(s.bad[0])!, kind: s.trait.kind, product: s.trait.kind === "network" || s.trait.kind === "equipment" ? "gateway" : productOf(s.bad), own: s.bad, level: n >= 10 ? "critical" : "high", sure: "likely", since: earliest(s.bad), explains: n,
      title: `${noun(s.bad)} ${s.label} ${kinds || !same ? "are offline" : "went offline together"}`,
      why: [`${n === s.all.length ? "All " + n : `${n} of the ${s.all.length}`} ${what} ${s.label} are offline, and ${s.otherBad ? `only ${s.otherBad} of the other ${s.others.length} ${s.otherBad === 1 ? "is" : "are"}` : `none of the other ${s.others.length} are`}.`,
        ...(same ? ["They all stopped within three minutes of each other."] : [])],
      not: ruledOut(f, s), steps: [...stepsFor(s, f), check(s.bad)] });
  }

  const weak = every.filter((d) => (d.status === "online" || d.status === "degraded") && d.failing.includes("wifi"));
  if (weak.length) {
    const floors = unique(weak.map((d) => floorOf(d.room))), signals = weak.flatMap((d) => (d.wifi === null ? [] : [d.wifi])), one = weak.length > 1 && floors.length === 1 && floors[0] !== null;
    add({ key: "weak", kind: "wifi", product: "casting", own: weak, level: weak.length >= 10 ? "high" : "medium", sure: one && weak.length >= FEW ? "likely" : "possible", since: null, explains: weak.length, not: [], title: `Weak Wi-Fi at ${noun(weak)}${one ? " on floor " + floors[0] : ""}`,
      why: [signals.length ? `The signal is ${unique([Math.min(...signals), Math.max(...signals)]).join(" to ")} dBm. Video needs about -67 or better.` : "The devices report a weak signal.",
        one ? "They are on one floor, so one access point may be off, or too far away." : weak.length === 1 ? "No other Chromecast has it, so this is probably where this one sits." : `They are on ${floors.length} floors, so this is probably where each one sits.`],
      steps: [one ? { text: `Check the access points on floor ${floors[0]}.`, href: "/network/equipment" } : { text: "Move the Chromecast from behind the TV with its extension cable." }, check(weak)] });
  }

  const faults = new Map<string, Thing[]>();
  for (const d of every) if (d.status === "degraded" && !seen.has(d.id)) { const k = d.kind + ":" + (d.failing[0] ?? ""); faults.set(k, [...(faults.get(k) ?? []), d]); }
  for (const [key, own] of faults) {
    const what = own[0].failing[0];
    add({ key, kind: "fault", product: productOf(own), own, level: own.length >= 10 ? "high" : "medium", sure: own.length >= FEW ? "likely" : "possible", since: null, explains: own.length,
      title: `${noun(own)} ${own.length === 1 ? "answers, but fails" : "answer, but fail"} ${what ? `the ${what.replace(/-/g, " ")} check` : "a check"}`,
      why: [own.length === 1 ? "The device is on the network, so the fault is on the device." : "They are on the network and fail the same check, so look for one setting they share."], not: ruledOut(f), steps: [...restart(own), check(own)] });
  }

  // A TV that is off by itself is normal. A Chromecast has no off switch.
  const left = offline(), quiet = left.filter((d) => d.kind === "tv").length, alone = left.filter((d) => d.kind === "cast");
  if (alone.length) add({ key: "alone", kind: "single", product: "casting", own: alone, level: "medium", sure: "possible", since: earliest(alone), explains: alone.length, title: alone.length === 1 ? `${alone[0].name} is offline` : `${noun(alone)} are offline, each on its own`,
    why: ["A Chromecast loses power when the TV’s USB socket goes off, or when a guest unplugs it."], not: [alone.length > 1 ? "They don’t share a switch, network, model or floor." : "Nothing it shares with other devices is broken.", ...ruledOut(f)],
    steps: [{ text: `Visit ${alone.length === 1 ? "the room" : "each room"} and check that it is plugged into a wall socket.` }, check(alone)] });

  // Devices that are offline as well stay with that cause, but a wrong room is worth its own line: nobody would look for it.
  const stray = (f.places ?? []).flatMap((p) => { const d = every.find((x) => x.id === p.device); return d ? [{ ...p, d }] : []; });
  if (stray.length) add({ key: "rooms", kind: "place", product: productOf(stray.map((p) => p.d)), own: stray.map((p) => p.d), level: "high", sure: stray.every((p) => p.by === "label") ? "certain" : "likely", since: Math.min(...stray.map((p) => p.since)), explains: stray.length, not: [],
    title: stray.length === 1 ? `${stray[0].d.name} is plugged in at room ${stray[0].seems}` : `${noun(stray.map((p) => p.d))} are in the wrong room`,
    why: ["A guest who casts, or a message to the room, reaches the wrong TV.", ...stray.slice(0, 3).map((p) => `${p.d.name} is on ${p.socket} on ${p.name}, which ${p.by === "label" ? "the switch names as" : "usually serves"} room ${p.seems}.`)],
    steps: [{ text: "Say where each one belongs.", href: "/rooms/setup" }] });

  for (const i of items) if (i.status === "online" && i.issues.length) add({ key: i.id, kind: "gear", product: "gateway", level: "low", title: i.name + (i.issues.length === 1 ? " has a fault" : ` has ${i.issues.length} faults`), sure: "certain", since: null, explains: i.issues.length, why: i.issues, not: [], steps: [{ text: "See each socket.", href: gearPage(i.id) }] });

  // The service monitor counts the same equipment. That is not one more problem.
  const alerts = (f.alerts ?? []).filter((a) => !(f.equipment && a.title === "Device manager needs attention")), level = (rows: AlertRow[]): Level => (rows.some((a) => a.severity === "critical") ? "high" : "medium"), start = (rows: AlertRow[]) => Math.min(...rows.map((a) => a.at));
  const probe = alerts.find((a) => a.title === "IPTV signal checks need attention"), channels = alerts.filter((a) => a.kind === "iptv" && (a.title.startsWith("Channel ") || a.title === "IPTV signal checks incomplete")), dark = channels.filter((a) => a.title.endsWith("has no healthy feed"));
  if (probe) add({ key: "probe", kind: "channels", product: "tv", level: "high", title: "The channel signal checker stopped", sure: "certain", since: probe.at, explains: channels.length + 1, not: [],
    why: ["It gives no answer, so nothing is known about the channels now.", ...(channels.length ? [`${many(channels.length, "channel alert")} can’t be trusted until it runs again.`] : [])], steps: [{ text: "Open the service monitor. It restarts by itself, at most a few times an hour.", href: "/system/monitor" }] });
  else if (channels.length) add({ key: "signal", kind: "channels", product: "tv", level: level(channels), sure: dark.length >= FEW ? "likely" : "possible", since: start(channels), explains: channels.length, not: [],
    title: dark.length ? `${many(dark.length, "TV channel")} ${dark.length === 1 ? "has" : "have"} no signal` : `${many(channels.length, "TV channel")} ${channels.length === 1 ? "has" : "have"} a poor signal`,
    why: [list(channels.map((a) => a.title), 5) + ".", ...(dark.length >= FEW ? ["Several stopped, so check what they share: the aerial, the dish or the headend."] : [])], steps: [{ text: "See which signal carries these channels.", href: "/iptv/headend" }, { text: "Check each channel.", href: "/iptv/channels" }] });
  const titles = new Map<string, AlertRow[]>();
  for (const a of alerts) if (a !== probe && !channels.includes(a)) titles.set(a.title, [...(titles.get(a.title) ?? []), a]);
  for (const [title, rows] of titles) {
    const repair = title.endsWith(" in a room"), guests = title === "Guest networks need attention", n = rows.length;
    add({ key: title, kind: repair ? "repair" : "alert", product: repair ? "casting" : guests ? "gateway" : title.startsWith("Traffic security") || rows[0].kind === "security" ? "security" : rows[0].kind === "iptv" ? "tv" : "system", level: level(rows),
      title: n === 1 ? title : repair ? title.replace("a room", n + " rooms") : `${title}, ${n} times`, sure: "certain", since: start(rows), explains: n, not: [], why: unique(rows.map((a) => a.detail)).slice(0, 3),
      steps: [repair ? { text: "Decide under Review.", href: "/review" } : guests ? { text: "See which network, and what a guest meets there.", href: "/network/guest-test" } : { text: "Open the service monitor.", href: "/system/monitor" }] });
  }

  cases.sort((a, b) => RANK[a.level] - RANK[b.level] || b.explains - a.explains || a.id.localeCompare(b.id));
  const missing = ([["TVs and Chromecasts", f.devices], ["Switches and access points", f.equipment], ["Internet lines", f.lines], ["Alerts", f.alerts]] as const).filter(([, v]) => !v).map(([n]) => n);
  return { cases, problems: cases.reduce((n, c) => n + c.explains, 0), quiet, missing };
}

const beside = (links: Link[], id: string) => unique(links.flatMap((l) => (l.from === id && l.to ? [l.to] : l.to === id ? [l.from] : [])));
const LINE: Record<Line["state"], Hop["state"]> = { up: "ok", slow: "warn", down: "bad", unknown: "none" };
const DEVICE: Record<Thing["status"], [Hop["state"], string]> = { online: ["ok", "Answers"], degraded: ["warn", "Fails a check"], offline: ["bad", "No answer"], unknown: ["none", "Not checked"] };
/** Every hop between the internet and a device. A hop that nothing reports on is shown as not known. */
export function pathOf(f: Facts, id: string): Hop[] | null {
  const d = f.devices?.find((x) => x.id === id);
  if (!d) return null;
  const line = f.lines?.find((l) => l.state === "up") ?? f.lines?.[0], items = f.equipment?.items ?? [], links = f.equipment?.links ?? [], at = f.where?.[d.mac ?? ""];
  const hops: Hop[] = [line ? { kind: "internet", id: line.id, name: line.name, note: line.state === "down" ? "Down" : line.ms === null ? "No reading" : Math.round(line.ms) + " ms", state: LINE[line.state] } : { kind: "internet", name: "Internet", note: "Not known", state: "none" },
    { kind: "gateway", name: "This device", note: (d.network && f.networks[d.network]) || "Gateway", state: "ok" }];
  if (at) {
    // The switch with the most others on it is taken as the top one, and one that works before one that doesn't.
    const top = items.filter((i) => i.kind !== "ap").sort((a, b) => beside(links, b.id).length - beside(links, a.id).length || Number(b.status === "online") - Number(a.status === "online"))[0]?.id ?? at.equipment, from = new Map<string, string | null>([[at.equipment, null]]);
    for (const q of from.keys()) for (const n of beside(links, q)) if (!from.has(n)) from.set(n, q);
    for (let x: string | null | undefined = from.has(top) ? top : at.equipment; x; x = from.get(x)) {
      const i = items.find((v) => v.id === x);
      hops.push({ kind: "equipment", id: x, name: i?.name ?? at.name, note: x === at.equipment ? "Socket " + at.port : "", state: i?.status === "online" ? (i.issues.length ? "warn" : "ok") : i?.status === "offline" ? "bad" : "none" });
    }
    if (at.through && !hops.some((h) => h.name === at.through)) hops.push({ kind: "ap", name: at.through, note: "Not watched", state: "none" });
  }
  const [state, note] = DEVICE[d.status];
  return [...hops, { kind: "device", id: d.id, name: d.name, note: state === "ok" && d.wifi !== null ? d.wifi + " dBm" : note, state }];
}

export type Answer = { source: "rules"; text: string; cases: string[]; room: string | null };
/** Answers a typed question from the same findings, without sending anything anywhere. */
export function answer(f: Facts, question: string, found = investigate(f)): Answer {
  const q = question.toLowerCase(), rooms = new Set((f.devices ?? []).map((d) => d.room?.toLowerCase())), room = (q.match(/\b\d{1,5}[a-z]?\b/g) ?? []).find((r) => rooms.has(r));
  const say = (text: string, cases: Case[] = [], at: string | null = null): Answer => ({ source: "rules", text, cases: cases.map((c) => c.id), room: at });
  const gap = found.missing.length ? ` ${list(found.missing)} can’t be read right now, so this may not be everything.` : "";
  if (room) {
    const own = f.devices!.filter((d) => d.room?.toLowerCase() === room), bad = own.filter((d) => d.status === "offline" || d.status === "degraded"), about = found.cases.filter((c) => c.rooms.some((r) => r.toLowerCase() === room));
    const name = own[0].room!, label = (d: Thing) => (d.kind === "cast" ? "Chromecast" : "TV");
    if (own.every((d) => d.status === "unknown")) return say(`Nothing in room ${name} has been checked yet.` + gap, [], name);
    if (!bad.length) return say(`Room ${name} works. Its ${list(unique(own.map(label)))} ${own.length === 1 ? "answers" : "answer"}, and nothing that is wrong in the hotel affects it.` + gap, [], name);
    const state = `In room ${name}, the ${list(bad.map((d) => label(d) + (d.status === "offline" ? " is offline" : " fails a check")))}.`;
    if (!about.length) return say(`${state} It is probably just switched off, because nothing else near it stopped.` + gap, [], name);
    return say(`${state} Most likely cause: ${about[0].title}. ${about[0].why[0]} Do this first: ${about[0].steps[0].text}` + gap, about, name);
  }
  if (/\b(internet|lines?|wan|fibre|slow|speed|broadband)\b/.test(q) && f.lines) {
    const about = found.cases.filter((c) => c.kind === "line"), good = f.lines.filter((l) => l.state === "up");
    if (about.length) return say(about.map((c) => `${c.title}. ${c.why.join(" ")}`).join(" ") + ` Do this first: ${about[0].steps[0].text}`, about);
    return say(good.length ? `The internet works. ${good.map((l) => `${l.name} answers in ${Math.round(l.ms ?? 0)} ms with ${l.lost ? Math.round(l.lost * 10) / 10 + "%" : "nothing"} lost.`).join(" ")}` : "No internet line gives a reading right now.");
  }
  const product = /\b(cast|casting|chromecasts?|phones?)\b/.test(q) ? "casting" : /\b(tvs?|channels?|iptv|picture|signal)\b/.test(q) ? "tv" : /\b(security|attacks?|threats?|virus|hack\w*)\b/.test(q) ? "security" : /\b(switch|switches|network|access points?|wi-?fi)\b/.test(q) ? "gateway" : null;
  const hits = product === "casting" ? "cast" : product === "tv" ? "tv" : null, its = new Set((f.devices ?? []).flatMap((d) => (d.kind === hits ? [d.id] : [])));
  // A stopped switch is a network cause, and still why casting doesn't work.
  const about = product ? found.cases.filter((c) => c.product === product || c.devices.some((id) => its.has(id))) : found.cases, n = about.reduce((s, c) => s + c.explains, 0), where = product ? " with " + { casting: "casting", tv: "TV", security: "security", gateway: "the network" }[product] : "";
  if (!about.length) return say(found.missing.length === 4 ? "The hotel’s readings can’t be read right now, so there is no answer yet." : `Nothing is wrong${where}.${found.quiet && product !== "security" ? ` ${many(found.quiet, "TV")} ${found.quiet === 1 ? "is" : "are"} switched off, which is normal.` : ""}` + gap);
  return say(`${many(about.length, "cause")} ${about.length === 1 ? "explains" : "explain"} ${n === 1 ? "the only problem" : `all ${n} problems`}${where}. ${about.slice(0, 3).map((c) => c.title + ".").join(" ")} Start with this: ${about[0].steps[0].text}` + gap, about);
}
