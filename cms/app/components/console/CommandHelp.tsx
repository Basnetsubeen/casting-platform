"use client";

import { COMMANDS } from "../../lib/cli";
import { remote } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { TOGGLE } from "./CommandLine";

/** The same devices from a terminal on the appliance itself. */
const OVER_SSH: [string, string][] = [
  ["hotelctl summary", "Fleet health at a glance"],
  ["hotelctl devices --status offline", "Every offline device"],
  ["hotelctl show 321", "One device by room, IP, MAC, name or id"],
  ["hotelctl add --ip 10.20.0.41 --platform android-tv --kind tv --room 321", "Register a TV"],
  ["hotelctl discover --add --room-from-name", "Find Cast devices and register new ones"],
  ["hotelctl diag 321", "Run diagnostics and print the next step"],
  ["hotelctl action 321 reboot", "Reboot a device"],
  ["hotelctl action 321 screenshot --out room321.png", "Capture what the guest sees"],
  ["hotelctl action 321 logs --out room321.log", "Pull recent Android logs"],
  ["hotelctl refresh --all", "Re-check every device now"],
  ["hotelctl events --limit 50", "Recent activity"],
];

function List({ rows }: { rows: [string, string][] }) {
  return <div className="table-wrap"><table className="dtable"><tbody>{rows.map(([use, what]) => <tr key={use} style={{ cursor: "default" }}><td className="mono eq-text">{use}</td><td className="muted eq-text">{what}</td></tr>)}</tbody></table></div>;
}
export default function CommandHelp() {
  const { can } = useCmsAuth();
  return <>
    {can("network.manage") && <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Settings commands</h2><p className="muted">They work on any page, with the same permissions as the pages. Every change is in the audit log.{can("system.shell") && !remote && " The same window also has the device’s own root shell, which runs any Linux command."}</p></div>
        <button type="button" className="btn btn-primary" onClick={() => window.dispatchEvent(new Event(TOGGLE))}>Open the command line</button></div>
      <List rows={COMMANDS.map((c) => [c.use, c.what])} />
    </section>}
    <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">TVs and cast devices over SSH</h2><p className="muted">On the device itself, for scripts. Add <span className="mono">--json</span> to any command.</p></div></div>
      <List rows={OVER_SSH} />
    </section>
  </>;
}
