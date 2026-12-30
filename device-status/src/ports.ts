export type Reading = {
  id: string; role: string; present: boolean; carrier: boolean; speed: number; duplex: string;
  errors: number; packets: number; changes: number;
};
export type Level = "attention" | "fault";
/** `cause` is the reason as a word the fleet hub understands. */
export type Verdict = { light: "ok" | "attention" | "lost" | "off" | "absent"; level?: Level; cause?: "lost" | "drops" | "damaged" | "slow" | "weak"; text: string; fix?: string };

/** Losing one of these stops something guests use. */
const GUEST_PORTS = ["HOTSPOT", "VLAN_TRUNK", "IPTV"];
/** These carry many people at once, so 100 Mbps means a damaged cable. */
const FAST_PORTS = ["WAN", ...GUEST_PORTS];
export const speedText = (mbps: number) => mbps >= 1000 ? `${mbps / 1000} Gbps` : `${mbps} Mbps`;

/**
 * `before` holds this port's readings from the last ten minutes, oldest first.
 * `used` is true once the port has had a cable in its present job, so an empty port on a new box isn't a fault.
 */
export function judge(now: Reading, before: Reading[], used: boolean): Verdict {
  // A phone or modem on USB. It has no cable speed to judge, and unplugged it is gone altogether.
  if (now.id === "port7") return now.present && now.carrier ? { light: "ok", text: "Connected over USB" }
    : { light: "lost", level: "attention", cause: "lost", text: "Nothing connected over USB", fix: "Connect the phone and turn on USB tethering, or connect the modem." };
  if (!now.present) return { light: "absent", text: "Not on this device" };
  if (!now.carrier) {
    if (["SPARE", "MGMT"].includes(now.role)) return { light: "off", text: "Nothing connected" };
    if (!used && now.role !== "WAN") return { light: "off", text: "No cable yet" };
    return { light: "lost", level: GUEST_PORTS.includes(now.role) ? "fault" : "attention", cause: "lost", text: "No cable, or the other end is off",
      fix: "Check that the cable is in at both ends and the other device has power. Then try another cable." };
  }
  // A counter that went down was reset, so there is nothing to compare.
  const since = (key: "errors" | "packets" | "changes") => Math.max(0, before.length ? now[key] - before[0][key] : 0);
  const drops = Math.floor(since("changes") / 2);
  if (drops >= 2) return { light: "attention", level: "attention", cause: "drops", text: `Link dropped ${drops} times in 10 minutes`,
    fix: "Replace the cable. If it continues, use another port on the switch." };
  if (since("errors") > 10 && since("errors") > since("packets") / 10_000) return { light: "attention", level: "attention", cause: "damaged", text: "Damaged data on this cable",
    fix: "Replace the cable. Keep it away from power cables." };
  if (now.duplex === "half" || (now.speed > 0 && now.speed <= 100 && FAST_PORTS.includes(now.role)))
    return { light: "attention", level: "attention", cause: "slow", text: `Slow link at ${speedText(now.speed)}${now.duplex === "half" ? ", one way at a time" : ""}`,
      fix: "Use a Cat 5e cable or better, and set the switch port to automatic speed." };
  return { light: "ok", text: now.speed > 0 ? `Connected at ${speedText(now.speed)}` : "Connected" };
}

export type Module = { maker: string; model: string; receiveDbm: number | null; weak: boolean };
/** `ethtool -m`: what a fibre module says about itself. Null for copper ports and drivers that can't tell. */
export function sfp(text: string): Module | null {
  const field = (name: string) => new RegExp(`^\\s*${name}\\s*:\\s*(.*)$`, "m").exec(text)?.[1].replace(/[^\x20-\x7e]/g, "").trim().slice(0, 40) ?? "";
  if (!field("Vendor name") && !field("Vendor PN")) return null;
  const dbm = /(-?[\d.]+) dBm/.exec(field("Receiver signal average optical power"));
  return { maker: field("Vendor name"), model: field("Vendor PN"), receiveDbm: dbm ? Number(dbm[1]) : null,
    weak: ["alarm", "warning"].some((k) => field(`Laser rx power low ${k}`) === "On") };
}
