// Run after building backend, iptv-probe and iptv-hls. No external inputs.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir,networkInterfaces,availableParallelism} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {Worker} from "node:worker_threads";
import {monitorEventLoopDelay} from "node:perf_hooks";
import {Prober} from "../dist/probe.js";
import {inspectMedia} from "../dist/media.js";
import {Runner} from "../../iptv-hls/dist/runner.js";
import {buildApp} from "../../iptv-hls/dist/app.js";
const {ProbeHealth}=await import((process.env.TEST_BACKEND_DIR || "../../backend")+"/dist/iptv/health.js");
const loopback=Object.entries(networkInterfaces()).find(([,rows])=>rows.some(r=>r.address==="127.0.0.1"))[0];
const root=mkdtempSync(join(tmpdir(),"iptv-stress-"));
const sine="sine=frequency=610";
const inputs=[
  ["color=c=black",sine,"black","present"],["testsrc2=duration=6",sine,"moving","present"],
  [null,"anullsrc","absent","silent"],[null,sine,"absent","present"],
  ["color=c=red",sine,"frozen","present"],["testsrc2=duration=6","anullsrc","moving","silent"],
  ["testsrc2=duration=6",null,"moving","absent"],
];
const files=inputs.map((_,i)=>join(root,i+".ts"));
const runner=new Runner({root,maxChannels:2,ifaceAddress:()=>"127.0.0.1",spawn:args=>{
  const at=args.indexOf("-i");
  const input=Number(args[at+1].match(/239\.5\.0\.(\d+):/)[1])-1;
  args.splice(at,2,"-stream_loop","-1","-re","-i",files[input]);
  return spawn("ffmpeg",args,{stdio:["ignore","ignore","pipe"]});
}});
const app=buildApp(runner);
const workers=[];
const lag=monitorEventLoopDelay({resolution:10});
const realtime=process.argv.includes("--realtime");
const sources=Array.from({length:realtime?28:98},(_,i)=>(i===7||i===8?"rtp":"udp")+"://239.5.0."+(i+1)+":1234");
const channels=["TV","RADIO"].map((kind,i)=>({id:kind,kind,source:sources[2*i],backupSource:sources[2*i+1]}));
async function waitFor(check){
  for(let i=0;i<160;i++){if(check())return;await sleep(125);}
  assert.fail("HLS deadline exceeded");
}
try {
  const clips=inputs.map(([video,audio],i)=>{
    execFileSync("ffmpeg",["-v","error",...(video?["-f","lavfi","-i",video+":size=640x360:rate=25"]:[]),
      ...(audio?["-f","lavfi","-i",audio]:[]),"-t","6","-threads","2","-c:v","libx264","-preset","veryfast",
      "-g","50","-sc_threshold","0","-c:a","aac","-f","mpegts",files[i]]);
    return readFileSync(files[i]);
  });
  // Both clips contain black and silence. Only one has continuous
  // overlap for two complete detection intervals.
  for(const seconds of [2,4]){
    const clip=execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=c=black:size=160x96:rate=12",
      "-f","lavfi","-i",sine,"-af","volume=0:enable='gte(t,"+(5-seconds)+")'","-t","5",
      "-threads","1","-c:v","libx264","-c:a","aac","-f","mpegts","pipe:1"]);
    const evidence=await inspectMedia(clip,true);
    assert.equal(evidence.picture,"black");
    assert.equal(evidence.sound,"silent");
    assert.equal((evidence.blackoutMs??0)>=3500,seconds===4);
  }
  const probe=new Prober({join:async(group,port,addr,ms,packet)=>{
    const clip=clips[(Number(group.split(".").pop())-1)%clips.length];
    // Pace the two live pairs at their real MPEG programme clock. Replay
    // background feeds in bursts to stress the transport parser and decoders.
    const id=Number(group.split(".").pop());
    const paced=realtime||id<=4;
    let seq=0;
    const start=performance.now();
    let origin;
    for(let i=0;i<clip.length;i+=1316) {
      const buf=clip.subarray(i,i+1316);
      if(paced) for(let k=0;k<buf.length;k+=188){
        if((buf[k+3]&32)&&buf[k+4]>=7&&(buf[k+5]&16)){
          const stamp=(buf.readUInt32BE(k+6)*2+(buf[k+10]>>7))/90;
          origin??=stamp;
          const due=start+stamp-origin-performance.now();
          if(due>0) await sleep(due);
          break;
        }
      }
      if(id===8||id===9){
        // Sequence gaps simulate lost datagrams while preserving a decodable TS.
        // The other feed advances the RTP clock faster than delivery.
        const h=Buffer.alloc(12);
        h[0]=128;h[1]=33;
        if(id===8 && seq%20===19) seq++;
        h.writeUInt16BE(seq++,2);
        h.writeUInt32BE(id===8?Math.round(90*(performance.now()-start)):seq*18000,4);
        packet(Buffer.concat([h,buf]));
      } else packet(buf);
    }
  }});
  const health=new ProbeHealth({socketPath:"",fetchResults:async()=>({...probe.info(),results:probe.results()})});
  for(let i=0;i<Math.min(8,Math.max(2,availableParallelism()-2));i++)
    workers.push(new Worker("for(;;) Math.sqrt(Math.random())",{eval:true}));
  lag.enable();
  const start=Date.now();
  for(const c of channels) assert.equal(runner.start(c.id,{kind:c.kind,interfaceName:loopback,
    sources:[c.source,c.backupSource].map(url=>({url,audioIsAac:true,video:"copy"}))}),"started");
  for(let round=0;round<2;round++){
    probe.setTargets({sources,interfaceName:loopback});
    await probe.idle();
    const results=probe.results();
    for(const [i,s] of sources.entries()){
      const q=results[s].quality;
      assert.deepEqual([q.picture,q.sound],inputs[i%inputs.length].slice(2),s+" round "+round);
      if(i===7) assert(q.lossPct>=4 && q.missing>=3);
      else assert.equal(q.lossPct,0);
      if(i===8) assert(q.jitterMs>=40);
    }
    await health.poll();
    if(round) {
      const faults=i=>health.view({kind:"TV",source:sources[i],backupSource:null}).primary.quality.confirmed;
      assert(faults(7).includes("Packet loss"));
      assert(faults(8).includes("High jitter"));
    }
    for(const c of channels) assert.equal(health.view(c).qualitySwitch,round?"backup":undefined,JSON.stringify(health.view(c)));
    console.log("validated",sources.length,"samples at",Date.now()-start,"ms");
  }
  await waitFor(()=>channels.every(c=>runner.state(c.id)==="ready"));
  const before=Date.now();
  for(const c of channels) {
    const [to,from]=health.outsideLg(c).order;
    assert.equal(to,c.backupSource);
    const response=await app.inject({method:"POST",url:"/channels/"+c.id+"/prefer",payload:{from,to}});
    assert.equal(response.json().accepted,true);
  }
  await waitFor(()=>runner.status().channels.every(c=>c.failover));
  const handoff=Date.now()-before;
  for(const c of channels){
    const playlist=()=>readFileSync(runner.file(c.id,"index.m3u8"),"utf8");
    const segments=()=>playlist().split("#EXT-X-DISCONTINUITY\n")[1]?.match(/seg\d+\.ts/g)??[];
    await waitFor(()=>segments().length>=4);
    const numbers=playlist().match(/seg\d+\.ts/g).map(s=>Number(s.slice(3,-3)));
    assert(numbers.every((n,i)=>!i||n===numbers[i-1]+1));
    const decoded=await inspectMedia(Buffer.concat(segments().map(f=>readFileSync(runner.file(c.id,f)))));
    assert.deepEqual(decoded,{picture:c.kind==="TV"?"moving":"absent",sound:"present"});
  }
  console.log({handoffMs:handoff,cpuWorkers:workers.length,elapsedMs:Date.now()-start,p99LoopMs:lag.percentile(99)/1e6,rssMiB:Math.round(process.memoryUsage().rss/1048576)});
} finally {
  lag.disable();
  await Promise.all(workers.map(w=>w.terminate()));
  await runner.stopAll();
  await app.close();
  rmSync(root,{force:true,recursive:true});
}
