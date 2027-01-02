// Disposable development headend. Never use the host's multicast network.
import { networkInterfaces } from "node:os";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, rmSync } from "node:fs";
import { createSocket } from "node:dgram";
import { Runner } from "./hls/dist/runner.js";
import { buildApp as hlsApp } from "./hls/dist/app.js";
import { Pictures } from "./hls/dist/picture.js";
import { Prober, dgramJoin } from "./probe/dist/probe.js";
import { buildApp as probeApp } from "./probe/dist/app.js";
import { headend } from "./headend.mjs";

if (Object.values(networkInterfaces()).flat().some(ip => !ip.internal)) {
  throw new Error("The local IPTV simulator requires network_mode none");
}
const feeds = [
  ["239.1.1.1",1234,"TV 1 PRIMARY",330],
  ["239.1.9.1",1234,"TV 1 BACKUP",550],
  ["239.1.1.2",5000,"TV 2 RTP",440],
  ["239.1.1.3",1234,"TV 3",660,990], // two sound languages: a low tone in English, a high one in French
  ["239.1.2.10",1234,"RADIO 10",392],
];
const sender = createSocket("udp4");
await new Promise(resolve => sender.bind(0,"127.0.0.1",resolve));
sender.setMulticastInterface("127.0.0.1");
sender.setMulticastLoopback(true);
sender.setMulticastTTL(0);

let stopping=false;
const encoders=[];
for (const [group,port,label,tone,second] of feeds) {
  const video=label.startsWith("TV");
  const args = ["-nostdin","-hide_banner","-loglevel","error","-filter_threads","1",
    ...(video ? ["-re","-f","lavfi","-i","testsrc2=size=480x270:rate=15"] : []),
    ...(!video ? ["-re"] : []),"-f","lavfi","-i","sine=frequency="+tone+":sample_rate=48000",
    ...(second ? ["-f","lavfi","-i","sine=frequency="+second+":sample_rate=48000","-map","0:v","-map","1:a","-map","2:a","-metadata:s:a:0","language=eng","-metadata:s:a:1","language=fra"] : []),
    ...(video ? ["-vf","drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:text='LOCAL TEST   "+label+"':x=18:y=18:fontsize=21:fontcolor=white:box=1:boxcolor=black@0.85:boxborderw=8",
      "-c:v","libx264","-preset","ultrafast","-g","15","-bf","0","-threads","1","-b:v","460k"] : []),
    "-af","volume=0.15","-c:a","aac","-b:a","64k","-f","mpegts","pipe:1"];
  const child=spawn("ffmpeg",args,{stdio:["ignore","pipe","inherit"]});
  encoders.push(child);
  child.on("exit",()=>{ if(!stopping) void shutdown(1); });
  let pending=Buffer.alloc(0),seq=0;
  child.stdout.on("data",chunk=>{
    pending=Buffer.concat([pending,chunk]);
    const paused=existsSync("/tmp/pause-"+tone);
    while(pending.length>=1316){
      let packet=pending.subarray(0,1316);
      pending=pending.subarray(1316);
      if(paused || stopping)continue;
      if(port===5000){
        const header=Buffer.alloc(12);
        header[0]=0x80;
        header[1]=33; // MPEG-TS with the standard 90 kHz RTP clock
        header.writeUInt16BE(seq++ & 65535,2);
        header.writeUInt32BE(Math.floor(performance.now()*90)>>>0,4);
        header.writeUInt32BE(0x41555241,8);
        packet=Buffer.concat([header,packet]);
      }
      sender.send(packet,port,group);
    }
  });
}

// Keep the simulated interface entirely inside this process. No changes to
// the hotel's network policy, saved interface, lineup or production binaries.
class LocalProbe extends Prober {
  setTargets(t){ super.setTargets({...t,interfaceName:"lo"}); }
}
class LocalRunner extends Runner {
  start(id,req){ return super.start(id,{...req,interfaceName:"lo"}); }
}
const probe=new LocalProbe({join:dgramJoin});
const runner=new LocalRunner({root:"/tmp/streams",maxChannels:4,ifaceAddress:()=>"127.0.0.1",
  encoder:{encoder:"software",reason:"Local IPTV simulator · synthetic TV and radio on isolated loopback. Saved hotel interfaces are not used."}});
const tv=await headend(sender);
const services=[[tv.app,"/run/headend-service/headend.sock"],[probeApp(probe),"/run/iptv-probe/probe.sock"],[hlsApp(runner,undefined,new Pictures("/tmp")),"/run/iptv-hls/hls.sock"]];
for(const [app,path] of services){
  rmSync(path,{force:true});
  await app.listen({path});
  chmodSync(path,0o600);
}
probe.start();
async function shutdown(code){
  if(stopping)return;
  stopping=true;
  probe.stop();
  for(const child of encoders)child.kill();
  await tv.stop();
  sender.close();
  await Promise.all(services.map(([app])=>app.close()));
  await runner.stopAll();
  process.exit(code);
}
for(const signal of ["SIGINT","SIGTERM"])process.on(signal,()=>void shutdown(0));
