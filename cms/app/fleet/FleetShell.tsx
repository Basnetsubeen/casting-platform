import { Navigation, PageIcon } from "../components/console/Navigation";
import { Globe2 } from "lucide-react";
import type { ReactNode } from "react";
import { Icon, type IconName } from "../components/icons";

/** The hub's products and their pages, in the same order as the hotel console. */
export const MENU: [product: string, icon: IconName, pages: string[]][] = [
  ["Hotels", "home", ["Hotels", "Monthly report", "Devices", "Organisation", "Standards"]],
  ["Casting", "cast", ["Casting"]],
  ["Guest gateway", "discover", ["Guest Wi-Fi", "Guest experience"]],
  ["Security", "shield", ["Security", "Gateways"]],
  ["Operations", "operations", ["Service quality", "Availability", "Alert rules", "Automation", "Bulk publish", "System updates"]],
  ["Management", "users", ["Site access", "My VPN", "Users", "Audit log"]],
];
export const HASH: Record<string, string> = {
  Hotels: "#hotels", "Monthly report": "#report", Devices: "#devices", Organisation: "#organisation", Standards: "#standards", Casting: "#casting", "Guest Wi-Fi": "#wifi", "Guest experience": "#journeys", "Guest history": "#history",
  Security: "#security", Gateways: "#gateways", "Service quality": "#quality", Availability: "#availability", "Alert rules": "#alerts", Automation: "#automation", "Bulk publish": "#publish", "System updates": "#updates",
  "Site access": "#access", "My VPN": "#vpn", Users: "#users", "Audit log": "#audit",
};

export function FleetTop({ home, find, children }: { home: () => void; find?: ReactNode; children?: ReactNode }) {
  return <header className="cx-top fl-topbar" data-find={!!find || undefined}>
    <button type="button" className="cx-brand" onClick={home}><Globe2 size={26} aria-hidden /><span><strong>Hotel fleet</strong><small>Central operations</small></span></button>
    {find}
    <div className="cx-meta">{children}</div>
  </header>;
}

/** The frame of the hub: top bar, product menu and one page. */
export function FleetShell({ page, allowed, home, find, account, children }: { page: string; allowed: (page: string) => boolean; home: () => void; find?: ReactNode; account?: ReactNode; children: ReactNode }) {
  const menu = MENU.map(([name, icon, pages]) => [name, icon, pages.filter(allowed)] as const).filter(([, , pages]) => pages.length);
  const here = page === "Guest history" ? "Guest experience" : page;
  const selected = menu.find(([, , pages]) => pages.length > 1 && pages.includes(here));
  const current = (p: string) => (p === here ? "page" as const : undefined);
  // Hotels always starts again from the whole fleet.
  const open = (p: string) => (e: React.MouseEvent) => { if (p === "Hotels" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); home(); } };
  return <div className="console fleet">
    <a className="cx-skip" href="#content" onClick={(e) => { e.preventDefault(); document.getElementById("content")?.focus(); }}>Skip to content</a>
    <FleetTop home={home} find={find}>{account}</FleetTop>
    <div className="cx-body">
      <label className="cx-choose">Page
        <select value={here} onChange={(e) => { if (e.target.value === "Hotels") home(); else location.hash = HASH[e.target.value]; }}>
          {menu.map(([name, , pages]) => <optgroup key={name} label={name}>{pages.map((p) => <option key={p}>{p}</option>)}</optgroup>)}
        </select></label>
      <Navigation name="Fleet" section={selected?.[0]} current={here} rail={<>
        {menu.map(([name, icon, pages]) => {
          const active = pages.includes(here), alone = pages.length === 1;
          return <div key={name} data-open={(active && !alone) || undefined}>
            <a href={HASH[pages[0]]} className="cx-product" aria-current={alone ? current(pages[0]) : undefined} aria-expanded={alone ? undefined : active} onClick={open(pages[0])}>
              <Icon name={icon} size={18} /><span>{name}</span></a>
          </div>;
        })}
      </>}>
        {selected?.[2].map((p) => <li key={p}>
          <a href={HASH[p]} aria-current={current(p)} onClick={open(p)}>
            <PageIcon label={p} />{p === "Hotels" ? "All hotels" : p}
          </a>
        </li>)}
      </Navigation>
      <main className="cx-main" id="content" tabIndex={-1}>{children}</main>
    </div>
  </div>;
}
