// Opt-in. FFmpeg, iptv-probe and iptv-hls dependencies required.
// Both multicast senders are restricted to the host's loopback interface.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@prisma/client";
import { buildApp as probeApp } from "../../iptv-probe/src/app.js";
import { Prober, dgramJoin } from "../../iptv-probe/src/probe.js";
import { inspectMedia } from "../../iptv-probe/src/media.js";
import { buildApp } from "../../iptv-hls/src/app.js";
import { Runner } from "../../iptv-hls/src/runner.js";
import { HlsClient } from "../src/iptv/hls-client.js";
import { ProbeHealth, dbTargets } from "../src/iptv/health.js";
import { registerIptvHls } from "../src/iptv/hls-routes.js";
import { registerIptvRoutes } from "../src/iptv/routes.js";
import { buildTestApp } from "./helpers.js";

test("black video with intact TS switches a running ticket and native TV to a decoded alternate", {timeout:45000},async t=>{
  const iface=Object.entries(networkInterfaces()).find(([,list])=>list?.some(i=>i.address==="127.0.0.1"))![0];
  const port=30000+process.pid%20000;
  const groups=["239.255.92.3","239.255.92.4"];
  const [source,backupSource]=groups.map(g=>"udp://"+g+":"+port);
  const row={id:"local",kind:"TV" as const,name:"Local",number:1,source,backupSource,isActive:true,convert:false};
  const db={iptvChannel:{findMany:async()=>[row],findUnique:async()=>row},
    siteConfig:{findUnique:async()=>({payload:{interfaceName:iface}})}} as unknown as PrismaClient;
  const root=mkdtempSync(join(tmpdir(),"iptv-quality-"));
  const runner=new Runner({root,maxChannels:1,ifaceAddress:()=> "127.0.0.1"});
  const prober=new Prober({join:dgramJoin});
  const host=buildApp(runner);
  const probe=probeApp(prober);
  t.after(async()=>{
    await host.close();await probe.close();
    await runner.stopAll();
    rmSync(root,{recursive:true,force:true});
  });
  for(const [i,group] of groups.entries()){
    const sock=createSocket("udp4");
    await new Promise<void>(resolve=>sock.bind(0,"127.0.0.1",resolve));
    sock.setMulticastInterface("127.0.0.1");
    sock.setMulticastLoopback(true);
    sock.setMulticastTTL(0);
    const ff=spawn("ffmpeg",["-hide_banner","-v","error","-re","-f","lavfi","-i",
      (i?"testsrc2=size=":"color=c=black:size=")+"480x270:rate=25","-f","lavfi","-i","sine=frequency=500",
      "-c:v","libx264","-g","25","-preset","ultrafast","-threads","1","-c:a","aac","-f","mpegts","pipe:1"],
      {stdio:["ignore","pipe","inherit"]});
    let pending=Buffer.alloc(0);
    ff.stdout.on("data",data=>{
      pending=Buffer.concat([pending,data]);
      while(pending.length>=1316){sock.send(pending.subarray(0,1316),port,group);pending=pending.subarray(1316);}
    });
    t.after(()=>{ff.stdout.removeAllListeners("data");ff.kill("SIGKILL");sock.close();});
  }
  const local={host:"127.0.0.1",port:0};
  const hls=new HlsClient({socketPath:"",url:await host.listen(local)});
  const health=new ProbeHealth({socketPath:"",url:await probe.listen(local),loadTargets:dbTargets(db)});
  const {app}=await buildTestApp(a=>{registerIptvHls(a,db,health,hls);registerIptvRoutes(a,db,health);});
  t.after(()=>app.close());
  await health.refreshTargets();
  await prober.idle();
  await health.poll();
  const first=health.view(row);
  assert.equal(first.primary.quality?.picture,"black",JSON.stringify(first));
  assert.equal(first.qualitySwitch,undefined);
  const remoteAddress="10.20.0.5";
  const ticket=await app.inject({method:"POST",url:"/api/iptv/watch",remoteAddress,payload:{channelId:row.id}});
  assert.equal(ticket.statusCode,200,ticket.body);
  const {url}=ticket.json();
  const get=(url:string)=>app.inject({url,remoteAddress});
  await delay(200);
  await prober.idle();
  assert.equal((await get(url)).statusCode,200);
  assert.equal(runner.status().channels[0].source,source);
  await health.poll();
  assert.equal(health.view(row).qualitySwitch,"backup",JSON.stringify(health.view(row)));
  const native=await get("/api/iptv/channels");
  assert.equal(native.json()[0].switchTo,"backup");
  const time=Date.now();
  let segments:string[]=[];
  while(Date.now()-time<13000){
    const response=await get(url);
    assert.equal(response.statusCode,200);
    assert.doesNotMatch(response.body,/239\.|udp:/);
    const fresh=response.body.split("#EXT-X-DISCONTINUITY\n")[1];
    segments=fresh?.match(/seg\d+\.ts/g)??[];
    if(segments.length>=2)break;
    await delay(250);
  }
  assert.equal(runner.status().channels[0].source,backupSource);
  assert.ok(segments.length>=2);
  const media=await Promise.all(segments.map(async file=>(await get(url.replace("index.m3u8",file))).rawPayload));
  assert.deepEqual(await inspectMedia(Buffer.concat(media)),{picture:"moving",sound:"present"});
});
