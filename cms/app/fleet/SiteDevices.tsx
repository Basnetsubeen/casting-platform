import { useState } from "react";
import type { SiteRight } from "../lib/permissions";
import { deviceName, Inventory, type Detail } from "./Dashboard";
import { useRelay } from "./SiteWifi";

type Check = { id: string; ok: boolean | null };
type Device = Parameters<NonNullable<Parameters<typeof Inventory>[0]["actions"]>>[0];

/** What each check means, and what hotel staff can do about it. The hotel sends only the check's id and result. */
const CHECKS: Record<string, [label: string, fix: string]> = {
  reachability: ["Answers on the network", "Check it has power, then its network cable or Wi-Fi. Turn it off at the wall for ten seconds and on again."],
  "cast-port": ["Cast service is running", "Restart the Chromecast. If it fails again, unplug it for ten seconds."],
  "cast-protocol": ["Cast answers correctly", "Restart the Chromecast. If it fails again, it may need setting up again."],
  "adb-port": ["TV accepts remote control", "Turn the TV on. If it is on, ask hotel IT to check network control in the TV’s settings."],
  "adb-auth": ["TV trusts this hotel’s server", "Ask hotel IT to approve this server on the TV."],
};
const START = { section: "Devices", filter: "" };

/** Rooms and equipment at one hotel, with checks and restarts for staff who have those rights. */
export function SiteDevices({ token, hotel, rights }: { token: string; hotel: Detail; rights: SiteRight[] }) {
  const relay = useRelay(token, hotel.id);
  const [on, setOn] = useState<{ device: Device; checks?: Check[] }>();
  const check = rights.includes("site.devices.check"), restart = rights.includes("site.devices.restart");
  if (!check && !restart) return <Inventory staff hotel={hotel} drill={START} />;
  const name = (d: Device) => (d.room ? "Room " + d.room + " · " : "") + deviceName(d);
  const send = async (action: "device.check" | "device.restart", device: Device) => {
    setOn({ device });
    const r = await relay.run(action, { action, device: device.id, room: device.room ?? null });
    if (r?.data) setOn({ device, checks: r.data as Check[] });
  };
  const bad = on?.checks?.find((c) => c.ok === false);
  return <>
    {on && <section className="fl-panel fs-access" aria-label="Device check" aria-busy={!!relay.busy}>
      <h2>{name(on.device)}</h2>
      <div role="status">
        {relay.busy ? <p className="fl-note">{relay.busy === "device.check" ? "Checking" : "Restarting"}. The hotel usually answers within 10 seconds.</p>
          : relay.note && <p className={relay.note.ok ? "fl-note" : "fl-warning"}>{relay.note.text}</p>}
      </div>
      {on.checks && <ul className="fs-checks">{on.checks.map((c) => <li key={c.id} data-ok={String(c.ok)}>
        <b>{c.ok ? "Passed" : c.ok === false ? "Failed" : "Not checked"}</b> {CHECKS[c.id]?.[0] ?? "Device check"}
        {c === bad && <small>{CHECKS[c.id]?.[1] ?? "Ask hotel IT to look at this device."}</small>}
      </li>)}</ul>}
      {on.checks && !bad && <p className="fl-note">The device looks healthy. If the guest still can’t cast, check that their phone is on the hotel Wi-Fi and pair it again.</p>}
    </section>}
    <Inventory staff hotel={hotel} drill={START} actions={(d) => d.id ? <div className="fl-actions">
      {check && <button className="fl-btn" disabled={!!relay.busy} aria-label={"Check " + name(d)} onClick={() => send("device.check", d)}>Check</button>}
      {restart && ["chromecast", "android-tv"].includes(d.platform ?? "") && <button className="fl-btn" disabled={!!relay.busy} aria-label={"Restart " + name(d)} onClick={() => {
        if (confirm("Restart " + name(d) + "? Anyone watching is interrupted for about a minute.")) send("device.restart", d);
      }}>Restart</button>}
    </div> : null} />
  </>;
}
