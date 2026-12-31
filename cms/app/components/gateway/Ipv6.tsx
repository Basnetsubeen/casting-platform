"use client";

import { fourOnly, isSocket, lineName, lines, networksOf, setSix, type Plan } from "../../lib/gateway";
import { useGateway } from "./GatewayProvider";
import { Panel, Pick, Table, Text } from "./kit";

/** IPv6 beside IPv4: which line it comes from and which networks have it. */
export default function Ipv6({ plan }: { plan: Plan }) {
  const { update, locked, state } = useGateway(), six = plan.ipv6;
  const nets = networksOf(plan).filter((n) => isSocket(n) && n.internet && !n.settings.off), ways = lines(plan);
  if (!six) return <Panel title="IPv6"><div className="empty"><p>{!ways.length ? "IPv6 needs an internet line. Add one above first." : !nets.length ? "IPv6 is for networks with internet, and none has it yet. Open a network above and turn it on." : "Devices use IPv4 only. With IPv6 as well, they reach services that have it directly, with the same sign-in, speed limits and blocks."}</p>
    <button type="button" className="btn" disabled={locked || !ways.length || !nets.length} onClick={() => update((d) => { for (const n of nets) setSix(d, n.id, true, ways[0].portId); })}>Turn on IPv6</button></div></Panel>;

  const now = state?.config.ipv6 ? state.six : undefined, missed = fourOnly(plan), fixed = six.static, dials = !!ways.find((l) => l.portId === six.wan)?.pppoe;
  const set = (change: (v: NonNullable<Plan["ipv6"]>) => void) => update((d) => change(d.ipv6!));
  return <Panel title="IPv6" note="Real internet addresses. Nothing outside can reach a device through them."
    action={<button type="button" className="btn btn-sm" disabled={locked} onClick={() => update((d) => { delete d.ipv6; })}>Turn off</button>}>
    {now && !now.line && !fixed && <p className="notice cx-pad">The provider hasn’t given this line IPv6. Ask whether it is part of the contract, with a block for the networks behind it (DHCPv6 prefix delegation). Until then everything uses IPv4.</p>}
    {missed.length > 0 && <p className="notice cx-pad">These policies block IPv4 addresses only: {missed.join(", ")}. If the same service has IPv6 addresses, add them to its list.</p>}
    <fieldset className="cx-plain cx-pad" disabled={locked}><div className="form-grid">
      <Pick label="Internet line" value={six.wan} options={ways.map((l) => [l.portId, lineName(l)])} hint="While this line is down, devices go on with IPv4 over the others." onChange={(v) => set((x) => { x.wan = v; if (ways.find((l) => l.portId === v)?.pppoe) delete x.static; })} />
      <Pick label="Addresses" value={fixed ? "fixed" : "auto"} options={[["auto", "Given by the provider"], ...(dials && !fixed ? [] : [["fixed", "Fixed, from the contract"] as [string, string]])]} hint={dials ? "This line dials in, so the provider always gives the block, a fixed one too." : undefined} onChange={(v) => set((x) => { if (v === "fixed") x.static = { address: "", gateway: "", prefix: "" }; else delete x.static; })} />
      {fixed && <>
        <Text label="This line’s address" mono value={fixed.address} placeholder="2001:db8:ffff::2/64" onChange={(v) => set((x) => { x.static!.address = v.trim(); })} />
        <Text label="Provider’s router" mono value={fixed.gateway} placeholder="2001:db8:ffff::1" onChange={(v) => set((x) => { x.static!.gateway = v.trim(); })} />
        <Text label="Block for the hotel" mono value={fixed.prefix} placeholder="2001:db8:40::/48" onChange={(v) => set((x) => { x.static!.prefix = v.trim(); })} />
      </>}
    </div></fieldset>
    <Table head={["Network", "IPv6", "Address now"]} empty="No network has internet.">
      {nets.map((n) => { const on = six.networks.some((v) => v.network === n.id), at = now?.networks[n.id]; return <tr key={n.id} style={{ cursor: "default" }}>
        <td>{n.name}</td><td><label className="cx-hit"><input type="checkbox" aria-label={"IPv6 for " + n.name} disabled={locked} checked={on} onChange={(e) => update((d) => setSix(d, n.id, e.target.checked, six.wan))} /></label></td>
        <td className={at ? "mono" : "muted"}>{!on ? "—" : at ?? (state?.config.ipv6?.networks.some((v) => v.network === n.id) ? "None yet" : "Not applied")}</td></tr>; })}
    </Table>
  </Panel>;
}
