// Run in the isolated four-port QA guest. See docs/MONITORING.md.
// Staged host-service builds and pre-encoded fixture files are read from cwd.
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { setTimeout as delay } from "node:timers/promises";
const text=path=>readFileSync(path,"utf8").trim();
assert.equal(text("/sys/class/dmi/id/sys_vendor"),"QEMU");
assert(existsSync("/run/casting-slot-confirmed") && !existsSync("/etc/casting-monitor-webhook.json"));
for(let i=1;i<=4;i++) assert.equal(text("/sys/class/net/port"+i+"/address"),"52:54:00:00:11:0"+i);
const {Runner}=await import(resolve("hls/runner.js"));
const {Prober,dgramJoin}=await import(resolve("probe/probe.js"));
const {buildApp}=await import(resolve("probe/app.js"));
const {inspectMedia}=await import(resolve("probe/media.js"));
const {default:{ProbeHealth}}=await import(resolve("health.cjs"));
const clips=["primary.ts","backup.ts"].map(f=>readFileSync(f));
const dir=mkdtempSync("/run/iptv-speed-");
const options={maxChannels:2,ifaceAddress:()=>"127.0.0.1",idleMs:120000};
const runner=new Runner({...options,root:dir+"/current"});
const comparison=process.argv.includes("--compare");
const baseline=comparison ? new (await import(resolve("../old/dist/runner.js"))).Runner({...options,root:dir+"/before"}) : null;
const groups=["239.255.90.101","239.255.90.102"];
const sources=groups.map(g=>"udp://"+g+":5154");
const channel={source:sources[0],backupSource:sources[1],kind:"TV"};
const probe=new Prober({join:dgramJoin});
const app=buildApp(probe);
const socketPath=dir+"/qa.sock";
const health=new ProbeHealth({socketPath,loadTargets:async()=>({sources,interfaceName:"lo",pairs:[[...sources,"TV"]]})});
const counters=()=>{
  const values=text("/proc/stat").split("\n")[0].split(/\s+/).slice(1,9).map(Number);
  return [values.reduce((a,b)=>a+b),values[3]+values[4]];
};
const sender=createSocket("udp4");
const load=[];
let timer;
try {
  await app.listen({path:socketPath});
  await new Promise(resolve=>sender.bind(0,"127.0.0.1",resolve));
  sender.setMulticastInterface("127.0.0.1");
  sender.setMulticastLoopback(true);
  sender.setMulticastTTL(0);
  const req={interfaceName:"lo",sources:sources.map(url=>({url,audioIsAac:true,video:"copy"}))};
  for(const kind of ["TV","RADIO"]) assert.equal(runner.start(kind,{...req,kind}),"started");
  if(baseline) for(const kind of ["TV","RADIO"]) assert.equal(baseline.start(kind,{...req,kind}),"started");
  // The monitor normally runs before viewers tune. Allow a cold VM to
  // establish the local probe connection before adding CPU pressure.
  if(!baseline) {
    health.start();
    for(let i=0;i<150 && probe.info().targetCount!==2;i++)await delay(200);
    assert.equal(probe.info().targetCount,2);
  }
  await delay(baseline ? 10000 : 2500);
  for(let i=0;i<3;i++)load.push(spawn("timeout",["120","nice","-n","10","python3","-c","while True: pass"]));
  const before=counters();
  const now=()=>performance.now();
  const start=now();
  // Constant mux rate of 400 kbit/s. Start intentional black and silence at
  // 35 s. PAT/PMT and transport packets continue throughout the fault.
  let offset=0;
  const fault=start+35000;
  timer=setInterval(()=>{
    const due=(now()-start)*50;
    while(offset<due && offset+1316<=clips[0].length) {
      for(const [i,g] of groups.entries()){
        if(comparison && i===0 && now()>=fault) continue;
        const clip=clips[comparison ? 1 : i];
        sender.send(clip.subarray(offset,offset+1316),5154,g);
      }
      offset+=1316;
    }
  },12);
  if (baseline) {
    // Use one sender, clock and fault for both builds. Avoid serial HTTP
    // polling delays while reading the actual published segments.
    const published={}, advanced=new Set(), primaries=new Set();
    while(now()-fault<18000 && advanced.size<4){
      for(const [name,worker] of [["current",runner],["before",baseline]]){
        for(const row of worker.status().channels){
          const key=name+"-"+row.id;
          assert.notEqual(row.state,"failed",key);
          if(row.state!=="ready")continue;
          if(!row.failover){
            if(now()<fault)primaries.add(key);
            continue;
          }
          assert(now()>=fault && primaries.has(key),"premature failover "+key);
          const list=text(worker.file(row.id,"index.m3u8"));
          const names=list.split("#EXT-X-DISCONTINUITY\n")[1]?.match(/seg\d+\.ts/g);
          if(!names)continue;
          const latest=names.at(-1);
          assert.equal(readFileSync(worker.file(row.id,latest))[0],71);
          published[key]??={ms:Math.round(now()-fault),latest};
          if(latest!==published[key].latest)advanced.add(key);
        }
      }
      await delay(50);
    }
    const after=counters();
    const busy=Math.round(1000*(1-(after[1]-before[1])/(after[0]-before[0])))/10;
    console.log("Comparison",JSON.stringify({published,busy}));
    assert.equal(advanced.size,4);
    assert(load.every(c=>c.exitCode===null) && busy>=70);
  } else {
    let decision, first, last;
    const switched={};
    const checks=[];
    const onChange=()=>{
      const view=health.view(channel);
      if (view.primary.checkedAt!==last) {
        last=view.primary.checkedAt;
        const a=view.primary.quality,b=view.backup?.quality;
        console.log("sample",Math.round(now()-fault),a?.picture,a?.sound,b?.picture,b?.sound,a?.lossPct,b?.lossPct,a?.jitterMs,b?.jitterMs);
        if(a?.picture==="black" || a?.sound==="silent")first??=now()-fault;
        if(a?.picture==="moving" && a.sound==="present" && now()<fault)checks.push(last);
      }
      for(const kind of ["TV","RADIO"]) if (health.view({...channel,kind}).qualitySwitch==="backup" && runner.prefer(kind,...sources)) decision??=now()-fault;
    };
    let started=false;
    const media={};
    while(now()-fault<58000){
      health.focus(channel,onChange);
      const rows=runner.status().channels;
      if(now()<fault && rows.length===2 && rows.every(r=>r.state==="ready"&&!r.failover)) started=true;
      for(const row of rows){
        assert.notEqual(row.state,"failed");
        if(!row.failover)continue;
        assert(decision>0 && started && checks.length,"expected a healthy sample and primary playback before confirmed faults");
        const list=text(runner.file(row.id,"index.m3u8"));
        const names=list.split("#EXT-X-DISCONTINUITY\n")[1]?.match(/seg\d+\.ts/g)??[];
        if(!names.length)continue;
        const bytes=names.map(n=>readFileSync(runner.file(row.id,n)));
        assert(bytes.every(b=>b[0]===71));
        switched[row.id]??=Math.round(now()-fault);
        if(names.length>=4)media[row.id]=Buffer.concat(bytes);
      }
      if(media.TV && media.RADIO)break;
      await delay(125);
    }
    const after=counters();
    const busy=Math.round(1000*(1-(after[1]-before[1])/(after[0]-before[0])))/10;
    console.log("Measured",JSON.stringify({first,decision,switched,busy}));
    assert(load.every(c=>c.exitCode===null) && busy>=70);
    assert(media.TV && media.RADIO);
    health.stop();
    clearInterval(timer);
    for (const kind of ["TV","RADIO"]) {
      const decoded=await inspectMedia(media[kind]);
      assert.deepEqual(decoded,{picture:kind==="TV"?"moving":"absent",sound:"present"});
    }
    console.log("PASS verified moving TV and audible TV and radio");
  }
} finally {
  clearInterval(timer);
  sender.close();
  health.stop();
  for (const child of load)child.kill();
  await Promise.all([runner.stopAll(),baseline?.stopAll()]);
  await app.close();
  await probe.idle();
  rmSync(dir,{recursive:true,force:true});
}
