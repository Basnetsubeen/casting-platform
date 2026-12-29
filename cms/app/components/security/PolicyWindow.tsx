import type {Rule} from "../../lib/gateway";
import {Tick} from "../gateway/kit";

type Window=NonNullable<Rule["window"]>;
const days=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const clock=(minutes:number)=>[Math.floor(minutes/60),minutes%60].map(n=>String(n).padStart(2,"0")).join(":");
export function describeWindow(w:Window){
 return w.days.map(d=>days[d]).join(" ")+" · "+clock(w.start)+"–"+clock(w.end)+(w.start>w.end?" next day":"")+" UTC";
}
export function PolicyWindow({window:w,change}:{window?:Window;change:(v?:Window)=>void}){
 return <div className="span-2">
 <Tick label="Limit to weekly hours" checked={!!w} onChange={on=>change(on?{days:[1,2,3,4,5],start:540,end:1020}:undefined)}/>
 {w&&<>
 <div className="cx-buttons" role="group" aria-label="Starting days in UTC">
 {days.map((d,i)=><button key={d} type="button" aria-pressed={w.days.includes(i)} className={"btn btn-sm"+(w.days.includes(i)?" btn-primary":"")} disabled={w.days.length===1&&w.days[0]===i} onClick={()=>change({...w,days:w.days.includes(i)?w.days.filter(n=>n!==i):[...w.days,i].sort()})}>{d}</button>)}
 </div>
 <div className="form-grid">
 {(["start","end"] as const).map(key=><label key={key} className="field"><span>{key==="start"?"Starts":"Ends"} (UTC)</span>
 <input type="time" className="input" value={clock(w[key])} onChange={e=>{if(e.target.value)change({...w,[key]:e.target.valueAsNumber/60000})}}/></label>)}
 </div>
 {w.start===w.end?<p role="alert">Start and end must differ.</p>:<p className="cx-hint">{describeWindow(w)}</p>}
 <p className="cx-hint">Only new connections are evaluated. Outside this window the next matching policy or network default applies. Place a block below a temporary allow if the network normally allows this traffic.</p>
 </>}
 </div>
}
