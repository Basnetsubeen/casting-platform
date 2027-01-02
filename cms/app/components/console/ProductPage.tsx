"use client";

import { useRouter } from "next/navigation";
import { Component, lazy, Suspense, useEffect } from "react";
import { mayLeave } from "../../lib/leave";
import { MOVED, OLD_LINKS } from "../../lib/products";
import { useCmsAuth } from "../../providers/CmsAuthProvider";

type Load = () => Promise<Record<string, unknown>>;
/** Loads a page's code when it is opened. `name` picks an export, `props` are fixed for that page. */
const page = (load: Load, props: object = {}, name = "default") => {
  const View = lazy(() => load().then((m) => ({ default: m[name] as React.ComponentType<Record<string, unknown>> })));
  return function Loaded(extra: object) { return <View {...props} {...extra} />; };
};
const devices: Load = () => import("../DevicesWorkspace"), overview: Load = () => import("./overviews"), content: Load = () => import("./content");

const headend: Load = () => import("../iptv/Headend");
const PAGES: Record<string, React.ComponentType<object>> = {
  "casting/": page(overview, {}, "CastingOverview"),
  "casting/live": page(() => import("../casting/LiveWall")),
  "casting/rules": page(() => import("../casting/Rules")),
  "casting/chromecasts": page(devices, { view: "list", only: "cast" }),
  "casting/paired": page(() => import("./Paired")),
  "casting/discovery": page(devices, { view: "discover" }),
  "casting/troubleshoot": page(() => import("./RoomCheck"), { kind: "cast" }),
  "casting/landing": page(content, {}, "CastingPage"),

  "iptv/": page(overview, {}, "TvOverview"),
  "iptv/tvs": page(devices, { view: "list", only: "tv" }),
  "iptv/assignments": page(content, {}, "Assignments"),
  "iptv/clone": page(() => import("../tv/ClonePanel")),
  "iptv/waiting": page(() => import("../screens/Waiting")),
  "iptv/screens": page(() => import("../screens/Screens")),
  "iptv/models": page(content, {}, "Models"),
  "iptv/troubleshoot": page(() => import("./RoomCheck"), { kind: "tv" }),
  "iptv/classes": page(content, { kind: "class" }, "TvDesign"),
  "iptv/themes": page(content, { kind: "theme" }, "TvDesign"),
  "iptv/channels": page(content, {}, "Channels"),
  "iptv/packages": page(() => import("../iptv/Packages")),
  "iptv/viewing": page(() => import("../iptv/Viewing")),
  "iptv/headend": page(headend, {}, "Signals"),
  "iptv/headend-channels": page(headend, {}, "Lineup"),
  "iptv/headend-cards": page(headend, {}, "Cards"),
  "iptv/headend-output": page(headend, {}, "OutputPage"),
  "iptv/announcements": page(() => import("../iptv/Campaigns")),
  "iptv/menus": page(content, {}, "Menus"),
  "iptv/services": page(content, {}, "Services"),
  "iptv/pages": page(content, {}, "CustomPages"),
  "iptv/events": page(content, {}, "Events"),
  "iptv/media": page(content, {}, "Media"),

  "rooms/": page(overview, {}, "RoomsOverview"),
  "rooms/troubleshoot": page(() => import("../rooms/GuestCare")),
  "rooms/board": page(() => import("../rooms/Board")),
  "rooms/ready": page(() => import("../rooms/Ready")),
  "rooms/housekeeping": page(() => import("../rooms/Housekeeping")),
  "rooms/orders": page(() => import("../rooms/Orders")),
  "rooms/minibar": page(() => import("../rooms/Minibar")),
  "rooms/check-outs": page(() => import("../rooms/CheckOuts")),
  "rooms/bookings": page(() => import("../rooms/Bookings")),
  "rooms/parcels": page(() => import("../rooms/Parcels")),
  "rooms/automatic-messages": page(() => import("../rooms/StayMessages")),
  "rooms/emergency": page(() => import("../rooms/Emergency")),
  "rooms/messages": page(() => import("../rooms/Messages")),
  "rooms/floors": page(devices, { view: "rooms" }),
  "rooms/guests": page(content, {}, "Guests"),
  "rooms/tablets": page(() => import("../RoomTablets")),
  "rooms/requests": page(() => import("../guest/RequestOptionsPanel")),
  "rooms/phones": page(() => import("../rooms/Phones")),
  "rooms/wake-ups": page(() => import("../guest/WakeUpCallsPanel")),
  "rooms/survey": page(() => import("../guest/SurveyPanel")),

  "gateway/": page(overview, {}, "GatewayOverview"),
  "casting/meeting-rooms": page(() => import("../casting/MeetingRooms")),
  "casting/quality": page(() => import("../casting/Quality")),
  "iptv/films": page(() => import("../iptv/Films")),
  "iptv/earlier": page(() => import("../iptv/CatchUp")),
  "gateway/areas": page(() => import("../wifi/AreasPanel")),
  "gateway/portals": page(() => import("../wifi/PortalPages")),
  "gateway/charges": page(() => import("../wifi/ChargesPanel")),
  "gateway/promotions": page(() => import("../wifi/PromosPanel")),
  "gateway/reports": page(() => import("../wifi/AreaReport")),
  "gateway/plans": page(() => import("../wifi/PlansPanel")),
  "gateway/codes": page(() => import("../wifi/CodesPanel")),
  "gateway/keys": page(() => import("../wifi/AccessKeys")),
  "gateway/events": page(() => import("../wifi/Meetings")),
  "gateway/devices": page(() => import("../wifi/OnlinePanel")),
  "gateway/limits": page(() => import("../wifi/FairUsePanel")),
  "gateway/allowed": page(() => import("../wifi/AllowedDevicesPanel")),
  "gateway/usage": page(() => import("../wifi/UsagePanel")),
  "gateway/activity": page(() => import("../wifi/Connectivity")),

  "review/": page(() => import("../review/Queue")),
  "review/automatic": page(() => import("../review/Automatic")),
  "review/fixed": page(() => import("../review/Fixed")),
  "review/browsers": page(() => import("../review/Browsers")),
  "review/decisions": page(() => import("../review/Queue"), {}, "Decisions"),

  "security/": page(overview, {}, "SecurityOverview"),
  "security/policies": page(() => import("../security/Policies")),
  "security/objects": page(() => import("../security/Objects")),
  "security/addresses": page(() => import("../security/Policies"), {}, "Addresses"),
  "security/nat": page(() => import("../security/Nat")),
  "security/sd-wan": page(() => import("../security/SdWan")),
  "security/vpn": page(() => import("../security/Vpn")),
  "security/threats": page(() => import("../SecurityPanel"), { view: "threats" }),
  "security/incidents": page(() => import("../security/Incidents")),
  "security/behaviour": page(() => import("../security/Behaviour")),
  "security/lists": page(() => import("../security/Lists")),
  "security/signatures": page(() => import("../security/Signatures")),
  "security/files": page(() => import("../security/Signatures"), {}, "Files"),
  "security/ssl": page(() => import("../security/Ssl")),
  "security/traffic": page(() => import("../security/LiveTraffic")),
  "security/rating": page(() => import("../security/Rating")),
  "security/explore": page(() => import("../security/Explorer")),
  "security/logs": page(() => import("../security/LogExport")),
  "security/boundaries": page(() => import("../security/Boundaries")),
  "security/apps": page(() => import("../SecurityPanel"), { view: "apps" }),
  "security/attacks": page(() => import("../ProtectionPanel")),

  "system/": page(overview, {}, "SystemOverview"),
  "network/": page(() => import("../gateway/Tools"), {}, "NetworkMap"),
  "network/interfaces": page(() => import("../gateway/Interfaces")),
  "network/connected": page(() => import("../gateway/Connected")),
  "network/equipment": page(() => import("../gateway/Equipment")),
  "network/wifi": page(() => import("../gateway/WifiAir")),
  "network/coverage": page(() => import("../gateway/Coverage")),
  "network/spare": page(() => import("../gateway/SpareDevice")),
  "network/capacity": page(() => import("../gateway/Capacity")),
  "network/lines": page(() => import("../gateway/LineUse")),
  "network/networks": page(() => import("../gateway/Networks")),
  "network/containers": page(() => import("../gateway/Containers")),
  "network/dhcp": page(() => import("../gateway/Dhcp")),
  "network/multicast": page(() => import("../gateway/Multicast")),
  "network/routes": page(() => import("../gateway/Routing"), {}, "Routes"),
  "network/dns": page(() => import("../gateway/Routing"), {}, "Dns"),
  "network/guest-test": page(() => import("../gateway/GuestTest")),
  "network/tools": page(() => import("../gateway/Tools"), {}, "Tools"),
  "network/history": page(() => import("../gateway/Tools"), {}, "History"),
  "rooms/devices": page(devices, { view: "list" }),
  "rooms/setup": page(devices, { view: "setup" }),
  "rooms/activity": page(devices, { view: "activity" }),
  "system/cli": page(() => import("./CommandHelp")),
  "system/opening": page(() => import("./Opening")),
  "system/timeline": page(() => import("./Timeline")),
  "system/automations": page(() => import("./Automations")),
  "system/monitor": page(() => import("../ServiceMonitor")),
  "system/services": page(() => import("../ServiceCatalog")),
  "system/hardware": page(() => import("../DevicePanel")),
  "system/server": page(content, {}, "Server"),
  "system/handover": page(() => import("./Handover")),
  "system/warranties": page(() => import("./Assets")),
  "system/report": page(() => import("../MonthlyReport")),
  "system/availability": page(() => import("./Availability")),
  "system/reports": page(() => import("./Reports")),
  "system/backups": page(() => import("../BackupStatusPanel")),
  "system/pms": page(() => import("../pms/PmsPanel")),
  "system/location": page(() => import("../localinfo/LocalInfoPanel")),
  "system/alerts": page(() => import("../AlertEmail")),
  "system/users": page(() => import("../UsersPanel")),
  "system/audit": page(() => import("../AuditPanel")),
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
  // Bookmarks, guides and alert emails from before still name Management, some with a section.
  useEffect(() => {
    const to = MOVED[product + "/" + id], section = new URLSearchParams(location.search).get("section");
    if (to) router.replace((!id && section && OLD_LINKS.management[section]) || to + location.search);
  }, [product, id, router]);
  const visit = (section: string) => { if (mayLeave()) router.push(OLD_LINKS.management[section] ?? "/system"); };
  if (!token) return null;
  if (!View) return <p className="muted">Opening…</p>;
  return <Guard key={product + "/" + id}><Suspense fallback={<section className="panel"><div className="empty">Loading…</div></section>}><View {...{ token, visit, go: visit }} /></Suspense></Guard>;
}
