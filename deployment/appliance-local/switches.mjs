// Pretend switches and access points for the local simulator. They answer like SNMP equipment, without a network.
const IF = "1.3.6.1.2.1.2.2.1.", IFX = "1.3.6.1.2.1.31.1.1.1.", LLDP = "1.0.8802.1.1.2.1.", ENTITY = "1.3.6.1.2.1.47.1.1.1.1.", POE = "1.3.6.1.2.1.105.1.3.1.1.", PSE = "1.3.6.1.2.1.105.1.1.1.";
const big = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(n)))); return b; };
const signIn = { version: "3", user: "monitor", auth: "sha256", authKey: "pretend-only", priv: "aes", privKey: "pretend-only" };
const NAMES = { 2: "Core switch", 11: "Floor 1 switch", 12: "Floor 2 switch", 21: "Lobby access point", 22: "Floor 1 access point", 23: "Floor 2 access point" };
const at = (n) => "10.10.10." + n;

/** `macs` are the devices plugged in or on Wi-Fi, shared out over the floors. `networks` are the gateway's VLANs, and `own` its hardware address. */
export function pretendSwitches(macs = [], started = Date.now() - 41 * 86_400_000, networks = [20, 30], own = "02:00:00:00:00:01") {
  // Socket: what is there, how busy in Mbps, and what is wrong with it.
  const floor = (up, ap, own) => Object.fromEntries([[24, { to: 2, back: up, mbps: 86 }], [23, { to: ap, back: 1, mbps: 31 }], ...own.map((mac, i) => [i + 1, { mac, mbps: 1 + (i % 7) }])]);
  const half = Math.ceil(macs.length / 2), one = macs.slice(0, Math.min(half, 20)), two = macs.slice(half, half + 20);
  const units = {
    2: { model: "SIM-24G-4X", software: "17.9.4", sockets: 28, ports: { 25: { to: 11, back: 24, mbps: 96 }, 26: { to: 12, back: 24, mbps: 94, slow: true }, 1: { mbps: 210, label: "Gateway" }, 3: { to: 21, back: 1, mbps: 44 }, 4: { mbps: 6, label: "Headend" } } },
    11: { model: "SIM-24P", software: "15.2.7", sockets: 24, watts: [370, 212], ports: { ...floor(25, 22, one), 20: { mbps: 3, errors: 45, label: "Room 118" } } },
    12: { model: "SIM-24P", software: "15.2.7", sockets: 24, watts: [370, 348], ports: { ...floor(26, 23, two), 21: { off: true, label: "Not used" } } },
    21: { model: "SIM-AP6", software: "8.10.185", sockets: 1, ports: { 1: { to: 2, back: 3, mbps: 44 } } },
    22: { model: "SIM-AP6", software: "8.10.185", sockets: 1, ports: { 1: { to: 11, back: 23, mbps: 31 } } },
    23: { model: "SIM-AP6", software: "8.10.185", sockets: 1, ports: { 1: { to: 12, back: 23, mbps: 24 } } },
  };
  const isAp = (n) => n > 20, dark = new Set(), shut = new Set(), QV = "1.3.6.1.2.1.17.7.1.4.3.1.", list = (ports) => { const b = Buffer.alloc(4); for (const p of ports) b[(p - 1) >> 3] |= 0x80 >> ((p - 1) & 7); return b; };
  // Every link carries every network. The first one, for guests, is missing at the floor 2 access point.
  const carried = Object.fromEntries([2, 11, 12].map((n) => [n, Object.fromEntries(networks.map((v, k) => [v, list(Object.entries(units[n].ports).filter(([, p]) => p.to ? k > 0 || p.to !== 23 : p.label === "Gateway" || (p.mac && k === 1)).map(([i]) => Number(i)))]))]));
  function answers(n) {
    const u = units[n], now = Date.now(), seconds = (now - started) / 1000, t = {};
    Object.assign(t, { "1.3.6.1.2.1.1.1.0": "Simulated " + (isAp(n) ? "access point" : "switch"), "1.3.6.1.2.1.1.3.0": Math.floor(seconds * 100), "1.3.6.1.2.1.1.5.0": NAMES[n], "1.3.6.1.2.1.1.6.0": n === 2 ? "Server room" : n === 21 ? "Lobby" : `Floor ${n % 10 === 1 || n === 22 ? 1 : 2}`, [ENTITY + "13.1"]: u.model, [ENTITY + "11.1"]: "SIMULATED-" + n, [ENTITY + "10.1"]: u.software });
    for (const [v, ports] of Object.entries(carried[n] ?? {})) Object.assign(t, { [QV + "2." + v]: ports, [QV + "3." + v]: list([]), [QV + "4." + v]: list([]) });
    if (u.watts) Object.assign(t, { [POE + "2.1"]: u.watts[0], [POE + "4.1"]: u.watts[1] });
    for (let i = 1; i <= u.sockets; i++) {
      const p = u.ports[i], cut = dark.has(n + "." + i), down = p?.off || shut.has(n + "." + i), up = !!p && !down && !cut, name = (i > 24 ? "te1/" : "gi1/") + i, bytes = up ? ((p.mbps * 1e6) / 8) * (seconds + 30 * Math.sin(seconds / 400 + i)) : 0;
      Object.assign(t, { [IF + "2." + i]: name, [IF + "3." + i]: 6, [IF + "7." + i]: down ? 2 : 1, [IF + "8." + i]: up ? 1 : 2, [IF + "14." + i]: Math.floor(((p?.errors ?? 0) * seconds) / 60), [IF + "20." + i]: 0, [IFX + "1." + i]: name, [IFX + "18." + i]: p?.label ?? "", [IFX + "15." + i]: p?.slow ? 100 : i > 24 ? 10_000 : 1000, [IFX + "6." + i]: big(bytes * 0.22), [IFX + "10." + i]: big(bytes), ["1.3.6.1.2.1.10.7.2.1.19." + i]: 3, ["1.3.6.1.2.1.17.1.4.1.2." + i]: i, [LLDP + "3.7.1.3." + i]: name });
      if (!isAp(n) && i <= 24) Object.assign(t, { [PSE + "3.1." + i]: cut ? 2 : 1, [PSE + "6.1." + i]: isAp(p?.to) && !cut ? 3 : 2 });
      if (p?.to) Object.assign(t, { [`${LLDP}4.1.1.9.0.${i}.1`]: NAMES[p.to], [`${LLDP}4.1.1.12.0.${i}.1`]: Buffer.from([isAp(p.to) ? 0x10 : 0x20, 0]), [`${LLDP}4.2.1.3.0.${i}.1.1.4.${at(p.to)}`]: 2 });
      const heard = n === 2 ? (p?.to === 11 ? one : p?.to === 12 ? two : []).slice() : p?.mac ? [p.mac] : p?.to === 2 && !isAp(n) ? (n === 11 ? two : one).slice() : [];
      if (!isAp(n)) t["1.3.6.1.2.1.17.1.4.1.2." + i] = i;
      if (!isAp(n) && (p?.label === "Gateway" || (n !== 2 && p?.to === 2))) heard.push(own);
      for (const mac of heard) t["1.3.6.1.2.1.17.7.1.2.2.1.2.30." + mac.split(":").map((h) => parseInt(h, 16)).join(".")] = i;
    }
    return t;
  }
  const open = ({ address }) => {
    const n = Number(address.split(".").pop()), known = units[n] && address === at(n);
    let tree = known ? answers(n) : null;
    const need = () => { if (!tree) throw new Error("no answer"); return tree; };
    return { get: async (oids) => oids.map((o) => need()[o] ?? null), walk: async (oid) => new Map(Object.entries(need()).filter(([k]) => k.startsWith(oid + ".")).map(([k, v]) => [k.slice(oid.length + 1), v])), set: async (oid, value) => { need(); if (oid.startsWith(QV)) { carried[n][oid.split(".").pop()] = value; tree = answers(n); return; } (oid.startsWith(IF + "7.") ? shut : dark)[value === 1 ? "delete" : "add"](n + "." + oid.split(".").pop()); tree = answers(n); }, close: () => undefined };
  };
  /** Everything but one access point, which is left for the page to find. */
  const items = [2, 11, 12, 21, 22].map((n) => ({ name: NAMES[n], kind: isAp(n) ? "ap" : "switch", place: n === 2 ? "Server room" : "", address: at(n), ...signIn, ...(isAp(n) ? {} : { restarts: true, networks: true }) }));
  return { open, items, async fill(equipment) { if (!equipment.view().items.length) for (const item of items) await equipment.add(item); } };
}
