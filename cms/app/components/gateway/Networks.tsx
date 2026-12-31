"use client";

import Link from "next/link";
import { useState } from "react";
import { Plus } from "lucide-react";
import { addNetwork, address, freePorts, freeSubnet, freeVlan, gatewayOf, isSocket, kindOf, networksOf, placeOf, portNumber, SUBNET, type Net, type NewNetwork, type Plan, type Tag } from "../../lib/gateway";
import { usePoll } from "../console/bits";
import type { Area } from "../wifi/shared";
import Ipv6 from "./Ipv6";
import { useGateway } from "./GatewayProvider";
import { Open, Panel, Table, useEditing, useOpened, WithPlan } from "./kit";
import NetworkForm, { hands } from "./NetworkForm";

const Off = () => <span className="muted">Off</span>;
const range = (n: Net) => n.settings.pool ? [n.settings.pool.start, n.settings.pool.end] : SUBNET.test(n.subnet) ? [address(n.subnet, 10), address(n.subnet, -6)] : ["—", "—"];
/** Where a new network can go without anything else changing: a shared port, or else a free one. */
export const roomFor = (d: Plan) => (d.ports.find((p) => p.role === "VLAN_TRUNK" && isSocket(p)) ?? freePorts(d)[0])?.portId;
export const newNetwork = (d: Plan, kind: NewNetwork["kind"]) => { const on = roomFor(d); return addNetwork(d, { kind: on ? kind : "APPS", name: "", on: on ?? "", vlan: on ? freeVlan(d) : undefined, subnet: freeSubnet(d) }); };

/** Management → Networks and VLANs. `guest` shows only the networks with a sign-in page, for the gateway pages. */
export default function Networks({ guest = false }: { guest?: boolean }) {
  return <WithPlan>{(plan) => <><NetworkList guest={guest} />{!guest && <Ipv6 plan={plan} />}</>}</WithPlan>;
}
function NetworkList({ guest }: { guest: boolean }) {
  const { plan, state, locked, areaWish } = useGateway(), d = plan!;
  const [saved, setSaved] = useState(0), areas = usePoll<Area[]>("/api/wifi/areas?" + saved), heard = usePoll<{ neighbours: { port: string; active: boolean }[] }>("/api/network/gateway/tables", 15_000);
  const edit = useEditing<string>(), [fresh, setFresh] = useState(false);
  const nets = networksOf(d).filter((n) => !guest || n.role === "HOTSPOT"), full = guest && !roomFor(d);
  const live = (id: string) => networksOf(state!.config).some((v) => v.id === id), count = (id: string) => heard?.neighbours.filter((v) => v.port === id).length;
  const open = (id: string) => { setFresh(false); edit.open(id); };
  useOpened(open);
  const add = () => { const kind = guest ? "GUEST" as const : "LAN" as const; setFresh(true); edit.add((x) => { newNetwork(x, kind); }, newNetwork(structuredClone(d), kind)); };
  return <>
    <Panel title={guest ? "Guest networks" : "Networks"} note={full ? "Every port is in use. Set one to Unused under Interfaces and IPs to add a network." : guest ? undefined : "New connections between networks are blocked until a policy allows them."}
      action={<button type="button" className="btn btn-primary btn-sm" disabled={locked || full} onClick={add}><Plus size={15} /> {guest ? "New guest network" : "Add network"}</button>}>
      <Table head={["Name", "Type", "Interface", "Network and gateway", "DHCP", "NAT", "Internet", "Hotspot", "Devices"]} empty={guest ? "No guest network yet." : "No networks yet. Add one to get started."}>
        {nets.map((v) => { const sockets = (v.settings as Tag).ports, n = count(v.id), area = areas?.find((a) => live(v.id) ? a.bindings.some((b) => b.network === v.id) : a.id === areaWish[v.id]); return <tr key={v.id} onClick={() => open(v.id)}>
          <td><Open onClick={() => open(v.id)}>{v.name}</Open>{v.settings.off ? <span className="status status-offline">Switched off</span> : !live(v.id) && <small className="cx-hint" style={{ display: "block" }}>After you apply</small>}</td><td>{kindOf(v)}</td>
          <td>{placeOf(v)}{sockets && <small className="cx-hint" style={{ display: "block" }}>and port {sockets.map(portNumber).join(", ")}</small>}</td><td className="mono">{v.subnet}<small className="cx-hint" style={{ display: "block" }}>{SUBNET.test(v.subnet) && gatewayOf(v)}</small></td>
          <td className="mono" onClick={(e) => e.stopPropagation()}>{hands(v) ? <Link href={"/network/dhcp?open=" + v.id}>{range(v)[0]}<small style={{ display: "block" }}>to {range(v)[1]}</small></Link> : !isSocket(v) ? <span className="muted">Containers</span> : v.settings.relay ? "Relay to " + v.settings.relay.join(", ") : <Off />}</td>
          <td>{v.role === "PMS" || v.settings.nat === false ? <Off /> : d.nat?.find((r) => r.from === v.id)?.address ? <span className="mono">{d.nat.find((r) => r.from === v.id)!.address}</span> : "On"}</td>
          <td>{v.role === "PMS" ? <span className="muted">Never</span> : v.internet ? v.settings.limit ? v.settings.limit.downKbps / 1000 + " / " + v.settings.limit.upKbps / 1000 + " Mbps" : "Yes" : <span className="muted">No</span>}</td>
          <td onClick={(e) => e.stopPropagation()}>{v.role !== "HOTSPOT" ? <span className="muted">—</span> : v.settings.signIn === false ? "Open to all" : <Link href="/gateway/areas">{area?.name ?? "Hotel’s own page"}</Link>}</td>
          <td className="cx-num" onClick={(e) => e.stopPropagation()}>{n ? <Link href={"/network/connected?net=" + v.id}>{n}</Link> : heard ? 0 : "—"}</td>
        </tr>; })}
      </Table>
    </Panel>
    {edit.key && <NetworkForm edit={edit} fresh={fresh} guest={guest} areas={areas} onSaved={() => setSaved((v) => v + 1)} />}
  </>;
}
