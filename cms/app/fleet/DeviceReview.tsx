import { useEffect, useRef } from "react";
import { ArrowRight, ChevronRight, ShieldCheck, X } from "lucide-react";
import s from "./deviceReview.module.css";

const labels = { aligned: "On target", drift: "Version mismatch", missing: "Missing details", unassigned: "No target", unverified: "Unverified" };
export type Policy = keyof typeof labels;
export type Device = {
  id: string; name: string; room: string | null; kind: string; brand: string; model: string;
  firmware: string; status: string; target: string | null; off: boolean; seen: string | null; received: string | null;
  endpoint: string; platform: string; checked: string | null; policy: Policy; reason: "manager" | "stale" | "revoked" | null;
};
export const when = (v: string | null) => v ? new Date(v).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Never";
export const kindLabel: Record<string, string> = { tv: "TV", "cast-dongle": "Chromecast", stb: "TV box" };

export function Coverage({ counts, selected, pick }: {
  counts: Partial<Record<Policy, number>>; selected: string; pick: (policy: string) => void;
}) {
  const total = Object.values(counts).reduce((n, v) => n + v, 0);
  const aligned = counts.aligned ?? 0;
  return <section className={s.review} aria-label="Firmware coverage">
    <div className={s.summary}>
      <ShieldCheck size={22} aria-hidden />
      <div><h2>Firmware coverage</h2>
        <p>{aligned.toLocaleString()} of {total.toLocaleString()} devices match the chosen version</p></div>
      <strong>{total ? Math.floor(100 * aligned / total) + "%" : "—"}</strong>
    </div>
    <div className={s.track} aria-hidden>{(Object.keys(labels) as Policy[]).map(p =>
      <span key={p} data-policy={p} style={{ flex: counts[p] ?? 0 }} />)}</div>
    <div className={s.picks}>{(Object.keys(labels) as Policy[]).map(p =>
      <button type="button" key={p} aria-pressed={p === selected} data-policy={p} onClick={() => pick(p === selected ? "" : p)}>
        <span>{labels[p]}</span><b>{(counts[p] ?? 0).toLocaleString()}</b><ChevronRight size={15} aria-hidden />
      </button>)}</div>
    <p>Includes every matching device in the selected location and type. Choose a group to investigate.</p>
  </section>;
}

function steps(d: Device, admin: boolean) {
  if (d.reason === "revoked") return ["Check the hotel’s enrolment with an administrator. Confirm the appliance identity before restoring reporting."];
  if (d.reason === "stale") return ["Check the hotel heartbeat and WAN connection. Wait for a fresh report before taking action on room devices."];
  if (d.reason === "manager") return ["The device manager is unavailable. Check the controller service and wait for a new inventory."];
  const list: string[] = [];
  if (d.status === "unknown") return ["Request a fresh device check from the hotel. Compare the last check with the hotel report time."];
  if (d.status === "offline" || d.status === "degraded") {
    list.push(d.kind === "cast-dongle" ? "Check receiver power, room assignment and the casting network. Confirm there is no active guest session before restarting." :
      "Check power and the IPTV network in this room. If several rooms are affected, inspect the hotel gateway and headend first.");
  }
  if (d.policy === "drift") list.push("Verify model compatibility with the chosen version. Plan a test in an empty room before scheduling maintenance.");
  if (d.policy === "missing") list.push("Collect the model and installed version from the device manager before checking firmware.");
  if (d.policy === "unassigned") list.push(admin ? "Review supported versions under Models and versions. A target changes reporting only." :
    "Ask a Fleet administrator to choose a supported firmware version for this model.");
  if (!d.room) list.push("Confirm whether this endpoint belongs in a guest room or a shared space.");
  return list.length ? list : ["The latest report shows this device online and on target. Check room history if a guest reported an intermittent fault."];
}

export function DeviceReview({ device: d, close, open, admin }: { device: Device; close: () => void; open: () => void; admin: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog aria-labelledby="device-heading" ref={dialog} className={s.drawer}
    onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div>
      <header><span>{kindLabel[d.kind]} · {d.room ? "Room " + d.room : "Shared area"}</span>
        <button className="btn btn-sm" aria-label="Close device details" onClick={close}><X size={18}/></button></header>
      <h2 id="device-heading">{d.name}</h2>
      <p>{[d.brand, d.model, d.platform].filter(Boolean).join(" · ")}</p>
      <dl>{[["State", d.status], ["Firmware", d.firmware || "Not reported"], ["Target", d.target || "Not chosen"],
        ["Coverage", labels[d.policy]], ["Last seen", when(d.seen)], ["Device check", when(d.checked)],
        ["Hotel report", when(d.received)], ["Device ID", d.endpoint]].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <h3>Next checks</h3><ol>{steps(d, admin).map(step => <li key={step}>{step}</li>)}</ol>
      <button className="btn btn-primary" type="button" onClick={open}>Open {d.room ? "room " + d.room : "hotel"} <ArrowRight size={17} /></button>
    </div>
  </dialog>;
}
