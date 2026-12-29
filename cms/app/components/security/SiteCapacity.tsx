"use client";

import {useState} from "react";
import {Activity, ChevronDown, Cast, Cpu, Minus, Plus, RotateCcw, Smartphone, Tv, Users, Network} from "lucide-react";
import "./capacity.css";

const initial = [1500,700,700,4000,101,8].map(String);
const labels = ["Guest devices","IPTV screens","Casting receivers","IoT devices","Connections per guest device","Connections per other device"];
const icons = [Smartphone,Tv,Cast,Cpu,Users,Network];
const format = (n:number)=>n.toLocaleString("en-US");

export function SiteCapacity({limit}:{limit?:number}) {
  const [values, setValues] = useState(initial);
  const [reserve,setReserve] = useState(25);
  const counts = values.map(Number);
  const valid = (i:number)=>/^\d+$/.test(values[i]) && counts[i]<=1000000 && (i<4 || counts[i]>0);
  const ready = values.every((_,i)=>valid(i));
  const devices = counts.slice(0,4).reduce((a,b)=>a+b,0);
  const loads = counts.slice(0,4).map((x,i)=>x*counts[i===0?4:5]);
  const peak = loads.reduce((a,b)=>a+b,0);
  const minimum = Math.ceil(peak*100/(100-reserve));
  const change = (i:number,s:string)=>setValues(v=>v.map((x,j)=>j===i?s:x));
  function field(i:number) {
    const Icon=icons[i], min=i<4?0:1;
    return <div className="cap-field" key={i}>
      <label htmlFor={"cap-"+i}><Icon size={17} aria-hidden/>{labels[i]}</label>
      <div className="cap-step">
        <button type="button" aria-label={"Decrease "+labels[i]} disabled={!valid(i)||counts[i]<=min} onClick={()=>change(i,String(counts[i]-1))}><Minus size={16}/></button>
        <input id={"cap-"+i} type="number" inputMode="numeric" min={min} max={1000000} value={values[i]} aria-invalid={!valid(i)}
          onChange={e=>change(i,e.target.value)}/>
        <button type="button" aria-label={"Increase "+labels[i]} disabled={!valid(i)||counts[i]>=1000000} onClick={()=>change(i,String(counts[i]+1))}><Plus size={16}/></button>
      </div>
      {!valid(i)&&<small role="alert">Enter a whole number from {min} to 1,000,000.</small>}
    </div>;
  }
  return <details className="cap-plan">
    <summary>
      <span className="cap-emblem"><Activity size={21}/></span>
      <strong>Hotel capacity planner</strong>
      <span className="cap-totals">{ready ? format(devices)+" devices · "+format(peak)+" estimated connections":"Check your inputs"}</span>
      <ChevronDown size={18} className="cap-chevron"/>
    </summary>
    <div className="cap-content">
      <div>
        <div className="cap-label">Peak device counts
          <button type="button" className="btn btn-sm" onClick={()=>{setValues(initial);setReserve(25)}}><RotateCcw size={14}/> Reset</button>
        </div>
        <div className="cap-fields">{[0,1,2,3].map(field)}</div>
        <div className="cap-label">Traffic assumptions</div>
        <div className="cap-fields">{[4,5].map(field)}</div>
      </div>
      <section className="cap-report" aria-label="Estimated firewall capacity">
        <span>Minimum entries per appliance</span>
        <strong role="status">{ready?format(minimum):"—"}</strong>
        <div className="cap-reserve"><label htmlFor="reserve">Free capacity</label>
          <select id="reserve" value={reserve} onChange={e=>setReserve(Number(e.target.value))}>
            {[10,20,25,30,40,50].map(x=><option key={x} value={x}>{x}%</option>)}
          </select>
        </div>
        <div className="cap-strip" aria-hidden>{ready && peak>0 && loads.map((n,i)=><i key={i} style={{width:100*n/minimum+"%"}}/>)}</div>
        {[...loads,minimum-peak].map((n,i)=><div className="cap-line" key={i}><i/>{i===4?"Reserved entries":labels[i]}<b>{ready?format(n):"—"}</b></div>)}
        <div className="cap-check">{!ready?"Correct the highlighted values.":!limit?"Verify the limit on both appliances.":limit<minimum?format(minimum-limit)+" more entries needed on this appliance.":"Within this firewall’s "+format(limit)+" entry limit."}</div>
        {ready && loads[0]>262144 && <p role="alert">Guest demand exceeds one HA copy. Split the load before deployment.</p>}
      </section>
    </div>
    <p>Planning only. These estimates leave firewall limits unchanged and exclude bandwidth, decoding and inspection throughput.</p>
  </details>;
}
