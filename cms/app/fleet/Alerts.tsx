import { BellRing } from "lucide-react";

export type HotelAlert = { kind: string; severity: "critical" | "warning"; title: string; since: string; acknowledged: boolean };

export function AlertsDetail({ alerts, live }: { alerts: HotelAlert[]; live: boolean }) {
  const critical = alerts.filter((a) => a.severity === "critical").length;
  return <section className="fl-recovery fr-detail" aria-label="Open alerts">
    <div className="fr-legend">
      <strong><BellRing size={18} aria-hidden /> Open alerts</strong>
      {!live ? <small>Historical · no current report</small>
        : <span className={"fr-badge " + (critical ? "fr-incident" : alerts.length ? "fr-untested" : "fr-verified")}>
          {alerts.length ? alerts.length + " open" + (critical ? ", " + critical + " critical" : "") : "None open"}</span>}
    </div>
    {alerts.length > 0 && <ul className="fr-alerts">
      {alerts.map((a, i) => <li key={i}>
        <span className={"fr-badge " + (a.severity === "critical" ? "fr-incident" : "fr-untested")}>{a.severity === "critical" ? "Critical" : "Warning"}</span>
        <strong>{a.title}</strong>
        <small>Since {new Date(a.since).toLocaleString()}{a.acknowledged && " · Acknowledged"}</small>
      </li>)}
    </ul>}
  </section>;
}
