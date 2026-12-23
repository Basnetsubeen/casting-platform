"use client";

import { useRouter } from "next/navigation";
import { Component, lazy, Suspense, useEffect } from "react";
import { mayLeave } from "../../lib/leave";
import { OLD_LINKS } from "../../lib/products";
import { useCmsAuth } from "../../providers/CmsAuthProvider";

type Load = () => Promise<Record<string, unknown>>;
/** Loads a page's code when it is opened. `name` picks an export, `props` are fixed for that page. */
const page = (load: Load, props: object = {}, name = "default") => {
  const View = lazy(() => load().then((m) => ({ default: m[name] as React.ComponentType<Record<string, unknown>> })));
  return function Loaded(extra: object) { return <View {...props} {...extra} />; };
};
const devices: Load = () => import("../DevicesWorkspace"), overview: Load = () => import("./overviews"), content: Load = () => import("./content");

const PAGES: Record<string, React.ComponentType<object>> = {
  "casting/": page(overview, {}, "CastingOverview"),
  "casting/chromecasts": page(devices, { view: "list", only: "cast" }),
  "casting/paired": page(() => import("./Paired")),
  "casting/discovery": page(devices, { view: "discover" }),
  "casting/troubleshoot": page(() => import("./RoomCheck"), { kind: "cast" }),
  "casting/landing": page(content, {}, "CastingPage"),

  "iptv/": page(overview, {}, "TvOverview"),
  "iptv/tvs": page(devices, { view: "list", only: "tv" }),
  "iptv/assignments": page(content, {}, "Assignments"),
  "iptv/clone": page(() => import("../tv/ClonePanel")),
  "iptv/models": page(content, {}, "Models"),
  "iptv/troubleshoot": page(() => import("./RoomCheck"), { kind: "tv" }),
  "iptv/classes": page(content, { kind: "class" }, "TvDesign"),
  "iptv/themes": page(content, { kind: "theme" }, "TvDesign"),
  "iptv/channels": page(content, {}, "Channels"),
  "iptv/announcements": page(content, {}, "Announcements"),
  "iptv/menus": page(content, {}, "Menus"),
  "iptv/services": page(content, {}, "Services"),
  "iptv/pages": page(content, {}, "CustomPages"),
  "iptv/events": page(content, {}, "Events"),
  "iptv/media": page(content, {}, "Media"),

  "rooms/": page(overview, {}, "RoomsOverview"),
  "rooms/floors": page(devices, { view: "rooms" }),
  "rooms/guests": page(content, {}, "Guests"),
  "rooms/tablets": page(() => import("../RoomTablets")),
  "rooms/requests": page(() => import("../guest/RequestOptionsPanel")),
  "rooms/wake-ups": page(() => import("../guest/WakeUpCallsPanel")),
  "rooms/survey": page(() => import("../guest/SurveyPanel")),

  "gateway/": page(overview, {}, "GatewayOverview"),
  "gateway/portals": page(content, {}, "Portals"),
  "gateway/plans": page(() => import("../wifi/PlansPanel")),
  "gateway/codes": page(() => import("../wifi/CodesPanel")),
  "gateway/devices": page(() => import("../wifi/OnlinePanel")),
  "gateway/allowed": page(() => import("../wifi/AllowedDevicesPanel")),
  "gateway/usage": page(() => import("../wifi/UsagePanel")),
  "gateway/activity": page(() => import("../wifi/Connectivity")),

  "security/": page(overview, {}, "SecurityOverview"),
  "security/policies": page(() => import("../security/Policies")),
  "security/addresses": page(() => import("../security/Policies"), {}, "Addresses"),
  "security/nat": page(() => import("../security/Nat")),
  "security/sd-wan": page(() => import("../security/SdWan")),
  "security/vpn": page(() => import("../security/Vpn")),
  "security/threats": page(() => import("../SecurityPanel"), { view: "threats" }),
  "security/apps": page(() => import("../SecurityPanel"), { view: "apps" }),
  "security/attacks": page(() => import("../ProtectionPanel")),

  "management/": page(overview, {}, "ManagementHome"),
  "management/interfaces": page(() => import("../gateway/Interfaces")),
  "management/networks": page(() => import("../gateway/Networks")),
  "management/dhcp": page(() => import("../gateway/Dhcp")),
  "management/routes": page(() => import("../gateway/Routing"), {}, "Routes"),
  "management/dns": page(() => import("../gateway/Routing"), {}, "Dns"),
  "management/map": page(() => import("../gateway/Tools"), {}, "NetworkMap"),
  "management/tools": page(() => import("../gateway/Tools"), {}, "Tools"),
  "management/history": page(() => import("../gateway/Tools"), {}, "History"),
  "management/devices": page(devices, { view: "list" }),
  "management/setup": page(devices, { view: "setup" }),
  "management/activity": page(devices, { view: "activity" }),
  "management/cli": page(devices, { view: "cli" }),
  "management/monitor": page(() => import("../ServiceMonitor")),
  "management/services": page(() => import("../ServiceCatalog")),
  "management/hardware": page(() => import("../DevicePanel")),
  "management/server": page(content, {}, "Server"),
  "management/backups": page(() => import("../BackupStatusPanel")),
  "management/pms": page(() => import("../pms/PmsPanel")),
  "management/location": page(() => import("../localinfo/LocalInfoPanel")),
  "management/alerts": page(() => import("../AlertEmail")),
  "management/users": page(() => import("../UsersPanel")),
  "management/audit": page(() => import("../AuditPanel")),
};

/** Keeps the menu usable when one page fails, for example after an upgrade replaced its code. */
class Guard extends Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <section className="panel"><div className="empty"><p role="alert">This page couldn’t be opened.</p><button type="button" className="btn" onClick={() => location.reload()}>Reload</button></div></section> : this.props.children;
  }
}

export default function ProductPage({ product, id }: { product: string; id: string }) {
  const { token } = useCmsAuth();
  const router = useRouter();
  const View = PAGES[product + "/" + id];
  // Bookmarks and alert emails from before the product menus name a section of /management.
  useEffect(() => {
    const section = product === "management" && !id && new URLSearchParams(location.search).get("section");
    if (section) router.replace(OLD_LINKS.management[section] ?? "/management");
  }, [product, id, router]);
  const visit = (section: string) => { if (mayLeave()) router.push(OLD_LINKS.management[section] ?? "/management"); };
  if (!token) return null;
  return <Guard key={product + "/" + id}><Suspense fallback={<section className="panel"><div className="empty">Loading…</div></section>}><View {...{ token, visit, go: visit }} /></Suspense></Guard>;
}
