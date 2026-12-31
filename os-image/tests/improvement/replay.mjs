// Same production module and synthetic events on two independent disks.
// The service clock is controlled. Timing here describes policy, not real latency.
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const vm=process.argv[2];
assert.ok(["baseline","candidate"].includes(vm));
const code=existsSync("jobs.json");
const service=createServer((req,res)=>{res.writeHead(req.url==="/healthy"?200:503);res.end();});
service.listen(0,"127.0.0.1");
await once(service,"listening");
const probe=async(ok=true)=>{
  const res=await fetch("http://127.0.0.1:"+service.address().port+(ok?"/healthy":"/offline"),{signal:AbortSignal.timeout(1500)});
  await res.text();
  return res.ok;
};
const profiles=code?JSON.parse(readFileSync("jobs.json","utf8")):
  ["early-wifi","early-room","burst-wifi","burst-room","burst-cast","burst-iptv"];
for(const profile of profiles) {
  for(const role of code && vm==="candidate"?["candidate","rollback"]:[vm]) {
    const moduleName=code && role!=="baseline"?profile+"-"+role+".mjs":"experience.mjs";
    const {Experience}=await import("./"+moduleName);
    const digest=createHash("sha256").update(readFileSync(moduleName)).digest("hex");
    await test(Experience,profile,role,digest);
  }
}
service.close();

async function test(Experience,profile,role,digest){
  const [type,path]=profile.split("-");
  let now=100000;
  const create=(enabled=true)=>new Experience(()=>now,()=>enabled,undefined,false,!code && role==="candidate"?profile:"");
  const x=create();
  let success=0, calls=0;
  const attempt=async()=>{calls++;return probe();};
  for(let n=0;n<24;n++){
    if(type==="early"){
      const key="job"+n;
      x.begin(path,key,undefined,"test",attempt);
      now+=10000;
      const before=calls;
      await x.recoverSilent(attempt);
      if(calls>before)success++;
      now+=5000;
      await x.recoverSilent(attempt);
      x.finish(path,key);
      now+=45000;
    } else {
      if(await x.retry(path,attempt))success++;
      now+=20000;
    }
  }
  // Disabled controllers never retry. A continued outage must not gain retries.
  const disabled=create(false);
  const unexpected=()=>{throw Error("unexpected call")};
  let blocked=0;
  const forbidden=async()=>{blocked++;return unexpected()};
  disabled.begin("wifi","job");
  disabled.begin("room","job",undefined,"test",forbidden);
  now+=15000;
  await disabled.retry(path,forbidden);
  await disabled.recoverSilent(forbidden);
  const offline=create();
  let failures=0;
  for(let i=0;i<6;i++){
    await offline.retry(path,async()=>{failures++;return probe(false)});
    now+=5000;
  }
  const busy=create();
  let parallel=0;
  await Promise.all(Array.from({length:50},()=>busy.retry(path,async()=>{parallel++;return probe()})));
  assert.equal(blocked,0);assert.equal(failures,1);assert.equal(parallel,1);
  if(code){
    // Congested queues, slow upstreams, other paths and explicit profiles
    // must all retain the original timing. Never replay a guest command.
    const custom=new Experience(()=>now,()=>true,undefined,false,"burst-"+(path==="room"?"wifi":"room"));
    const other=path==="wifi"?"room":"wifi";
    if(type==="early"){
      const crowded=create(), unrelated=create();
      for(let n=0;n<9;n++)crowded.begin(path,String(n),undefined,"test",forbidden);
      unrelated.begin(other,"other",undefined,"test",forbidden);
      custom.begin(path,"custom",undefined,"test",forbidden);
      now+=10000;
      for(const instance of [crowded,unrelated,custom])await instance.recoverSilent(forbidden);
    }else{
      const slow=create(), unrelated=create();
      await slow.retry(path,async()=>{now+=5000;return true});
      await unrelated.retry(other,probe);
      await custom.retry(path,probe);
      now+=20000;
      await slow.retry(path,forbidden);
      await unrelated.retry(other,forbidden);
      await custom.retry(path,forbidden);
    }
    assert.equal(blocked,0);
  }
  console.log("REVIEW "+JSON.stringify({role,profile,digest,success,calls,blocked,failures,parallel,...(code&&{guarded:true})}));
}
