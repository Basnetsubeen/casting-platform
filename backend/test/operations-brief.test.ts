import { afterEach, expect, it, vi } from "vitest";
import { reviewOutcomes } from "../src/fleet/guest-policy.js";
import { analyse, prioritise } from "../src/operations-brief.js";

const at=new Date();
const full={current:8,previous:12,n:24,before:24,peak:13,affected:24};
function row(name:string,values=full,simulated=false){
  return {at,name,simulated,stats:{missingTv:values}};
}
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();});
it("compares only covered pairs, weights hotels equally and keeps missing values unknown",()=>{
  const partial={...full,current:4,n:3,affected:1};
  const result=analyse([row("A"),row("B",partial)],["missingTv"],24,+at,true);
  expect(result.facts[0]).toMatchObject({average:6,delta:-4,matched:1,sites:2,coverage:56,peak:13});
  expect(result.problems.map(p=>p.hotel)).toEqual(["A","B"]);
  expect(result.checks).toEqual(["missingTv"]);
  const empty=analyse([{at:null,name:"",simulated:null,stats:{guests:{current:null,peak:null,previous:null,n:0,before:0,affected:0}}}],["guests"],24,+at,true);
  expect(empty.facts[0]).toMatchObject({average:null,peak:null,delta:null,coverage:0});
  expect(empty.stale).toBe(1);
});
it("withholds comparisons when simulated traffic is mixed with live readings",()=>{
  const sample=row("A",full,true);
  for(const rows of [[sample,row("B")],[{...sample,real:true}]]){
    expect(analyse(rows,["missingTv"],24,+at,true).facts[0].delta).toBeNull();
  }
});
it("recommends checks for recurring failures and withholds rate claims for sparse history",()=>{
  const base={service:"cast",prior:true,hours:24,confirmed:100,failed:0,failedHours:0,slow:0,recovered:0,unconfirmed:0,timedOut:null};
  const after={...base,prior:false,confirmed:95,failed:5,failedHours:2};
  expect(reviewOutcomes([base,after],24).join()).toContain("rose 5.0 percentage points");
  const limited=reviewOutcomes([{...base,hours:1},after],24).join();
  expect(limited).toContain("2 distinct hours");
  expect(limited).not.toContain("rose");
  expect(reviewOutcomes([{...after,failedHours:1}],24)).toEqual([]);
  expect(reviewOutcomes([{...base,prior:false,unconfirmed:3,timedOut:3}],24).join()).toContain("unconfirmed timeouts");
});
it("ranks only existing checks, never sends raw data or accepts model-written actions",async()=>{
  vi.useFakeTimers();
  vi.stubEnv("AURORA_BRIEF_MODEL","0");
  vi.stubEnv("FLEET_MODEL_HOST","loopback");
  let first="missingCast";
  const fetcher=vi.fn(async()=>Response.json({response:JSON.stringify({first})}));
  const checks:Array<"missingTv"|"missingCast">=["missingTv","missingCast"];
  expect(await prioritise(checks,fetcher)).toBe("rules");
  expect(fetcher).not.toHaveBeenCalled();
  vi.stubEnv("AURORA_BRIEF_MODEL","1");
  expect(await prioritise(checks,fetcher)).toBe("local");
  expect(checks[0]).toBe("missingCast");
  expect(await prioritise(checks,fetcher)).toBe("rules");
  vi.advanceTimersByTime(6000);
  first="restart";
  expect(await prioritise(checks,fetcher)).toBe("fallback");
  expect(checks).toEqual(["missingCast","missingTv"]);
  vi.advanceTimersByTime(6000);
  expect(await prioritise(checks,async()=>{throw Error("offline");})).toBe("fallback");
});
