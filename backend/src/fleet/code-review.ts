import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { z } from "zod";

const file = "backend/src/alerts/experience.ts";
export const hash = (s:string) => createHash("sha256").update(s).digest("hex");
export const source = () => readFileSync(new URL("../../src/alerts/experience.ts",import.meta.url),"utf8");
const validProfile = z.enum(["burst-wifi","burst-room","burst-cast","burst-iptv","early-wifi","early-room"]);

// Model output is a single expression in a closed grammar. Paths, assignments,
// service guards and the surrounding control flow are owned by the compiler.
export function grammar(profile:string) {
  const [mode,service] = validProfile.parse(profile).split("-");
  return mode==="early" ? {
    pattern:String.raw`^this\.tracks\.get\(id\)!\.pending\.size <= [1-8] \? 10000 : 15000$`,
    task:"Write a TypeScript conditional expression for the "+service+" verification delay. Use this.tracks.get(id)!.pending.size <= a small queue threshold (1 to 8) to check at 10000 ms, otherwise preserve 15000 ms. Prefer smaller queues if risk is high."
  } : {
    pattern:String.raw`^track\.lastSuccess - now <= [1-4]000 \? track\.lastSuccess \+ (1[6-9]000|20000) : track\.retryAfter$`,
    task:"Write a TypeScript conditional expression for the next allowed "+service+" retry time after success. If track.lastSuccess - now <= a threshold of 1000 to 4000 ms set it to track.lastSuccess + a cooldown of 16000 to 20000 ms, else track.retryAfter. Prefer longer cooldowns if risk is high. Use whole seconds in milliseconds."
  };
}

function diff(at:number,lines:string[],before:string[],after:string[]){
  const context = (rows:string[],sign=" ") => rows.map(row=>sign+row).join("\n");
  return ["--- a/"+file,"+++ b/"+file,
    "@@ -"+(at-2)+","+(before.length+6)+" +"+(at-2)+","+(after.length+6)+" @@",
    context(lines.slice(at-3,at)),context(before,"-"),context(after,"+"),
    context(lines.slice(at+before.length,at+before.length+3)),""].join("\n");
}

// Small queues can be verified early, but a real state response may still
// describe the old value. Preserve one normal-tick GET for that exact
// receipt. A failed GET has no readback and cannot schedule more traffic.
function roomVerification(lines:string[],at:number,change:string[]) {
  const start=lines.indexOf("  readback(key: string) {")-2;
  const mismatch=lines.indexOf("      return false;",start+2);
  const parallel=lines.indexOf("    await Promise.all([",at);
  if(start<3 || mismatch<=start+2 || mismatch>=at || parallel<=at ||
     lines[mismatch+1]!=='    };' ||
     lines[parallel-1]!=='    const wifi=due("wifi"),room=due("room");')throw Error("Room recovery source changed");
  const before=lines.slice(start,parallel+1);
  const after=[
    ...lines.slice(start,mismatch),
    '      if (!this.profile && retried && before.checked && this.clock() - before.at < 15000',
    '          && state !== "unknown" && state !== "unavailable" && this.roomFollowups.size < 8)',
    '        this.roomFollowups.set(digest, before);',
    ...lines.slice(mismatch,at),
    ...change,
    ...lines.slice(at+1,parallel+1),
    '      this.verifySlowRooms(now),'
  ];
  const method=[
    '  private readonly roomFollowups = new Map<string, Pending>();',
    '  private async verifySlowRooms(now: number) {',
    '    if (!this.roomFollowups.size) return;',
    '    const track = this.tracks.get("room")!;',
    '    const due: [string, Pending][] = [];',
    '    for (const [key, point] of this.roomFollowups) {',
    '      const age = now - point.at;',
    '      if (track.pending.get(key) !== point || age < 0 || age > 20000) {',
    '        this.roomFollowups.delete(key);',
    '      } else if (age >= 15000 && !track.busy) {',
    '        this.roomFollowups.delete(key);',
    '        due.push([key, point]);',
    '      }',
    '    }',
    '    if (!due.length || !this.allowed()) return;',
    '    track.busy = true;',
    '    try {',
    '      this.audit?.("room", "attempt");',
    '      const checks = await Promise.allSettled(due.map(async ([key, point]) => {',
    '        return track.pending.get(key) !== point || (point.recheck && await point.recheck());',
    '      }));',
    '      const ok = checks.every(c => c.status === "fulfilled" && c.value);',
    '      this.audit?.("room", ok ? "restored" : "failed");',
    '    } finally { track.busy = false; }',
    '  }',
  ];
  return {at:start,before,after:[...method,...after]};
}

export function buildPatch(profile:string,expression:string,base=source()){
  const match=new RegExp(grammar(profile).pattern).exec(expression);
  if(!match || match[0]!==expression)throw Error("Rejected generated code");
  const [mode,path]=profile.split("-");
  const early=mode==="early";
  const guard='!this.profile && id === "'+path+'"';
  const anchor=early?'        if(now-p.at<(this.profile==="early-"+id?10000:15000)) break;':
    '        if (this.profile==="burst-"+id) track.retryAfter=Math.min(track.retryAfter,track.lastSuccess+15000);';
  const lines=base.split("\n"), at=lines.indexOf(anchor);
  if(at<3||lines.lastIndexOf(anchor)!==at||at+4>=lines.length)throw Error("Recovery source changed");
  const change=early?[
    "        const delay = "+guard,
    "          ? ("+expression+")",
    '          : (this.profile === "early-" + id ? 10000 : 15000);',
    "        if (now - p.at < delay) break;"
  ]:[
    anchor,
    "        if ("+guard+" && track.retryFailures === 0) {",
    "          track.retryAfter = Math.min(track.retryAfter,",
    "            "+expression+");",
    "        }"
  ];
  const edit=profile==="early-room"?roomVerification(lines,at,change):{at,before:[anchor],after:change};
  const modified=lines.slice();
  modified.splice(edit.at,edit.before.length,...edit.after);
  const candidate=modified.join("\n");
  const patch=diff(edit.at,lines,edit.before,edit.after);
  const rollback=diff(edit.at,modified,edit.after,edit.before);
  const plan=[
    "Stop the pilot if failures, timeouts or upstream load rise above the recorded baseline, or any isolation check fails.",
    "Restore the previous signed application release through normal change control. Preserve site settings and data.",
    "For a source revert, check and apply rollback.patch to the exact reviewed candidate in a clean branch. Verify the original source hash, rebuild and repeat the VM comparison.",
    "Verify "+path+" service health, guest confirmations, disabled recovery and request volume before resuming rollout."
  ];
  return {candidate,patch,rollback,plan,baseHash:hash(base),sourceHash:hash(candidate)};
}

// Production compilation runs in the operator CLI. Development servers
// running from TypeScript also derive the expected build digest on review.
export function compile(sourceText:string){
  const ts:typeof import("typescript")=createRequire(import.meta.url)("typescript");
  return ts.transpileModule(sourceText,{fileName:"experience.ts",compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext
  }}).outputText;
}

const digest=z.string().regex(/^[0-9a-f]{64}$/);
const receipt=z.strictObject({
  role:z.enum(["baseline","candidate","rollback"]),digest,
  success:z.number().int(),calls:z.number().int(),parallel:z.literal(1),
  blocked:z.literal(0),failures:z.literal(1),guarded:z.literal(true)
});
const submission=z.strictObject({
  profile:validProfile,expression:z.string().max(150),baseHash:digest,sourceHash:digest,
  patchHash:digest,rollbackHash:digest,receipts:z.array(receipt).length(3)
});

export function validateCode(profile:string,data:unknown[],expected:string){
  const parsed=z.array(submission).length(1).safeParse(data);
  if(!parsed.success)return null;
  const [s]=parsed.data;
  if(s.profile!==profile)return null;
  try {
    const base=source();
    const {candidate,...patch}=buildPatch(profile,s.expression,base);
    if(patch.baseHash!==s.baseHash||patch.sourceHash!==s.sourceHash||
       hash(patch.patch)!==s.patchHash||hash(patch.rollback)!==s.rollbackHash||hash(compile(base))!==expected)return null;
    const [b,c,r]=s.receipts;
    const early=profile.startsWith("early-");
    if(b.role!=="baseline"||c.role!=="candidate"||r.role!=="rollback"||
       b.digest!==expected||c.digest===expected||hash(compile(candidate))!==c.digest||
       b.success!==(early?0:12)||b.calls!==(early?24:12)||c.success!==24||c.calls!==24||
       r.digest!==b.digest||r.success!==b.success||r.calls!==b.calls)return null;
    const code={...patch,expression:s.expression,receipts:s.receipts};
    return {digest:expected,before:b.success,after:c.success,callsBefore:b.calls,callsAfter:c.calls,
      code:{...code,id:hash(JSON.stringify(code))}};
  }catch{return null;}
}

// Rebuild the exact source change at decision time. PostgreSQL JSONB can
// reorder object keys, so parse the receipts into their original schema order.
export function currentPatch(profile:string,result:unknown,id?:string){
  try {
    const proof=result as NonNullable<ReturnType<typeof validateCode>>;
    const {code}=proof;
    if(!code||!id||id!==code.id)return false;
    const {candidate:_,...patch}=buildPatch(profile,code.expression);
    const receipts=z.array(receipt).length(3).parse(code.receipts);
    const [base,trial]=receipts;
    return base.digest===proof.digest&&base.calls===proof.callsBefore&&trial.calls===proof.callsAfter&&
      base.success===proof.before&&trial.success===proof.after&&patch.patch===code.patch&&patch.rollback===code.rollback&&patch.baseHash===code.baseHash&&
      patch.sourceHash===code.sourceHash&&JSON.stringify(patch.plan)===JSON.stringify(code.plan)&&
      hash(JSON.stringify({...patch,expression:code.expression,receipts}))===id;
  }catch{return false;}
}
