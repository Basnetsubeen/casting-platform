import Workflow from "../components/console/Workflow";
import { Navigation, PageIcon } from "../components/console/Navigation";
import { Globe2 } from "lucide-react";
import type { ReactNode } from "react";
import { Icon, type IconName } from "../components/icons";

/** The hub's products and their pages, in the same order as the hotel console. */
export const MENU: [product: string, icon: IconName, pages: string[]][] = [
  ["Hotels", "home", ["Hotels", "Monthly report", "Devices", "Organisation", "Standards"]],
  ["Admin centre", "layers", ["Admin centre"]],
  ["Casting", "cast", ["Casting"]],
  ["Guest gateway", "discover", ["Guest Wi-Fi", "Guest experience"]],
  ["Security", "shield", ["Security", "Sign-in & SSO", "Active sessions", "Gateways"]],
  ["Operations", "operations", ["Service quality", "Availability", "Alert rules", "Automation", "Improvement lab", "Bulk publish", "System updates"]],
  ["Management", "users", ["Site access", "My VPN", "Users", "Audit log"]],
];
export const HASH: Record<string, string> = {
  "Admin centre": "#admin-centre", Hotels: "#hotels", "Monthly report": "#report", Devices: "#devices", Organisation: "#organisation", Standards: "#standards", Casting: "#casting", "Guest Wi-Fi": "#wifi", "Guest experience": "#journeys", "Guest history": "#history",
  Security: "#security", "Sign-in & SSO": "#sign-in", "Active sessions":"#sessions", Gateways: "#gateways", "Service quality": "#quality", Availability: "#availability", "Alert rules": "#alerts", Automation: "#automation", "Improvement lab": "#improvements", "Bulk publish": "#publish", "System updates": "#updates",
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
  const next: Record<string, string[]> = {
    Hotels: ["Devices", "Service quality", "Bulk publish"],
    Casting: ["Guest experience", "Devices", "Guest Wi-Fi"],
    "Guest gateway": ["Gateways", "Casting", "Service quality"],
    Security: ["Active sessions", "Sign-in & SSO", "Gateways", "Security", "Automation", "Audit log"],
    Operations: ["Service quality", "Alert rules", "Automation", "Audit log"],
    Management: ["Users", "Site access", "Audit log", "Organisation"],
  };
  const here = page === "Guest history" ? "Guest experience" : page;
  const category = menu.find(([, , pages]) => pages.includes(here))?.[0];
  const links = (next[category ?? ""] ?? []).filter(p => p !== here && allowed(p)).map(label => ({ label, href: HASH[label] }));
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
      <main className="cx-main" id="content" tabIndex={-1}>{page !== "Hotels" && <Workflow key={page} links={links} />}{children}</main>
    </div>
  </div>;
}
