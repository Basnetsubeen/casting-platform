import { Panel } from "../components/gateway/kit";

type Rule = { zone: "guest" | "hotel" | "wan"; protocol: "any" | "tcp" | "udp"; port?: number; action: "count" | "drop" };
export type AddressGroup = { name: string; addresses: string[]; rules: Rule[] };
const first = (): Rule => ({ zone: "guest", protocol: "any", action: "count" });
const zones = { guest: "Guest destination", hotel: "Hotel destination", wan: "WAN source" };
export const cleanGroups = (groups: AddressGroup[]) => groups.map(g => ({
  ...g, name: g.name.trim(), addresses: [...new Set(g.addresses.flatMap(a => a.split(/[,\s]+/)).filter(Boolean))],
}));

export function Firewall({ groups, inherited, change }: {
  groups: AddressGroup[];
  inherited: { from: string; group: AddressGroup }[];
  change: (value: AddressGroup[]) => void;
}) {
  const update = (i: number, patch: Partial<AddressGroup>) => change(groups.map((g,j) => i === j ? {...g,...patch} : g));
  const preview = [...inherited, ...cleanGroups(groups).map(group => ({ from:"This level",group }))];
  return <Panel title="Firewall rulesets" note="Group IPv4 addresses and networks. Count matches first or block them at every selected hotel. Local restrictions stay in effect.">
    <div className="cx-pad">
      {groups.map((g,i) => {
        const rule = (k:number, patch:Partial<Rule>) => update(i,{rules:g.rules.map((r,j)=>k===j ? {...r,...patch} : r)});
        return <fieldset key={i} style={{border:"1px solid var(--line, #cdd6dc)", borderRadius:10, padding:16, marginBottom:16,minWidth:0}}>
          <legend>Address group {i+1}</legend>
          <div className="form-grid">
            <label>Group name<input className="input" maxLength={48} placeholder="Restricted destinations" value={g.name} onChange={e=>update(i,{name:e.target.value})}/></label>
            <label>IPv4 addresses or CIDRs<textarea className="input" rows={3} placeholder="192.0.2.0/24, 203.0.113.5" value={g.addresses.join("\n")} onChange={e=>update(i,{addresses:e.target.value.split("\n")})}/></label>
          </div>
          {g.rules.map((r,j)=><div key={j} style={{display:"flex", flexWrap:"wrap", alignItems:"end", gap:10, margin:"12px 0"}}>
            <label>Match<select className="input" value={r.zone} onChange={e=>rule(j,{zone:e.target.value as Rule["zone"]})}>
              {Object.entries(zones).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
            <label>Protocol<select className="input" value={r.protocol} onChange={e=>rule(j,{protocol:e.target.value as Rule["protocol"], port:undefined})}>
              <option value="any">All</option><option value="tcp">TCP</option><option value="udp">UDP</option></select></label>
            {r.protocol!=="any" && <label>Destination port<input className="input" type="number" min={1} max={65535} placeholder="All" value={r.port??""} onChange={e=>rule(j,{port:e.target.value ? Number(e.target.value):undefined})}/></label>}
            <label>Action<select className="input" value={r.action} onChange={e=>rule(j,{action:e.target.value as Rule["action"]})}>
              <option value="count">Count only</option><option value="drop">Block</option></select></label>
            {g.rules.length>1 && <button type="button" className="btn" onClick={()=>update(i,{rules:g.rules.filter((_,k)=>j!==k)})}>Remove rule</button>}
          </div>)}
          <button type="button" className="btn" disabled={g.rules.length>=12} onClick={()=>update(i,{rules:[...g.rules,first()]})}>Add rule</button>{" "}
          <button type="button" className="btn" onClick={()=>change(groups.filter((_,j)=>i!==j))}>Remove group</button>
        </fieldset>;
      })}
      <button type="button" className="btn" disabled={groups.length>=12} onClick={()=>change([...groups,{name:"",addresses:[],rules:[first()]}])}>Add address group</button>
      <p className="cx-hint">WAN rules match new forwarded connections on the original public port. Guest and hotel rules check destinations before proxying. Management access stays separate.</p>
      {!!preview.length && <details><summary>Preview rules including inherited groups</summary>
        {preview.map(({from,group},i)=><div key={i}><p><strong>{group.name || "Unnamed group"}</strong> · {from}</p>
          <code style={{overflowWrap:"anywhere"}}>{group.addresses.join(", ")}</code>
          <ul>{group.rules.map((r,j)=><li key={j}>{r.action==="drop"?"Block":"Count"} · {zones[r.zone]} · {r.protocol.toUpperCase()} {r.port??""}</li>)}</ul></div>)}
      </details>}
    </div>
  </Panel>;
}
