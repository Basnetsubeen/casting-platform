// Runs inside each offline VM. Only dependency traffic crosses loopback.
// The route harness supplies synthetic persistence, auth and Fastify dispatch.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {registerCastPairing,registerIptvHls,registerIptvPlayback,HlsClient,
  WifiReconciler,HttpPortalClient,roomControls} from './handlers.mjs';
import segment from './media.mjs';

const {end,profiles}=JSON.parse(readFileSync('jobs.json'));
const vm=process.argv[2];
assert.ok(['baseline','candidate'].includes(vm));
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const channel={id:'news',kind:'TV',isActive:true,source:'udp://239.1.1.1:1234'};
const room={id:'101',roomNumber:'101',tvs:[],isActive:true,stayId:'stay',chromecastIp:'192.0.2.10'};
const empty=async()=>[];
const mac='02:00:00:00:00:01',ip='10.10.20.23';
const playlist='#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:1\n#EXTINF:1,\nseg1.ts\n';

async function probe(Experience,path,mode){
  let now=0,start=0,attempt=0,session,grant,registered,started;
  const stats={actions:0,confirmed:0,writes:0,reads:0,first503:0,retryOK:0,unavailable:0,
    probeMatches:0,checkAt:[],holds:0};
  const x=new Experience(()=>now);
  const server=createServer(async(req,res)=>{
    const body=[];
    for await(const chunk of req)body.push(chunk);
    const input=body.length?JSON.parse(Buffer.concat(body).toString()):null;
    const send=(status,value)=>{res.writeHead(status);res.end(Buffer.isBuffer(value)||typeof value==='string'?value:JSON.stringify(value));};
    if(req.url==='/counters')return send(200,{devices:[]});
    if(req.method==='DELETE')return send(204);
    if(req.url==='/channels/news/index.m3u8'&&started)return send(200,playlist);
    if(req.url==='/channels/news/seg1.ts'&&started)return send(200,segment);
    if(req.url==='/api/states/light.cove'){
      stats.endpoint=req.url;
      const elapsed=now-start;
      const witness=req.headers['x-lab-observe']==='1';
      if(!witness){stats.reads++;stats.checkAt.push(elapsed);}
      if(mode==='offline'||(mode==='fault'&&elapsed>=12000)){
        if(!witness)stats.unavailable++;
        return send(503,{});
      }
      return send(200,{state:mode==='slow'&&elapsed<12000?'off':'on',attributes:{}});
    }
    if(req.url==='/api/services/light/turn_on'){
      assert.equal(input.entity_id,'light.cove');
      stats.writes++;
      return send(200,[]);
    }
    const target={cast:'/api/proxy/register',wifi:'/allowlist',iptv:'/channels/news'}[path];
    assert.equal(req.url,target);stats.endpoint=req.url;
    stats.writes++;
    if(++attempt===1&&mode!=='healthy')stats.first503++;
    if(mode==='offline'||(mode==='fault'&&attempt===1))return send(503,{});
    if(attempt===2)stats.retryOK++;
    if(path==='wifi'){
      assert.deepEqual(input.entries,[{mac,ip,downKbps:8000,upKbps:2000}]);
      grant=true;return send(204);
    }
    if(path==='cast'){
      assert.equal(input.guestSessionId,session.guestSessionId);
      assert.equal(input.chromecastIp,room.chromecastIp);
      registered=true;return send(200,{});
    }
    assert.equal(input.sources[0].url,channel.source);
    started=true;return send(200,{result:'started'});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const routes=new Map(),close=[];
  const app={experience:x,log:{warn(){}},jwt:{sign:data=>JSON.stringify(data),verify:JSON.parse},
    route:({url,handler})=>routes.set(url,handler),post:(url,...args)=>routes.set(url,args.at(-1)),
    get(){},decorate(){},addHook:(name,fn)=>{if(name==='onClose')close.push(fn);}};
  const db={siteConfig:{findUnique:async()=>null},tvClass:{findMany:empty},
    room:{findFirst:async()=>room},hotelLandingPage:{findFirst:async()=>null},
    castSession:{create:async({data})=>{session={...data,status:'ACTIVE',room};},findFirst:async()=>session,
      findUnique:async()=>session,updateMany:async()=>{session.status='TERMINATED';}},
    iptvChannel:{findUnique:async()=>channel}};
  async function post(route,body,extra={}){
    const reply={status:200,header(){return this;},code(n){this.status=n;return this;},
      send(data){return data;},serviceUnavailable(){this.status=503;}};
    const data=await routes.get(route)({body,headers:{},ip:'192.0.2.11',query:{},log:app.log,...extra},reply);
    return {status:reply.status,data};
  }
  const hls=new HlsClient({url});
  if(path==='cast')registerCastPairing(app,db,{sessionTtlMinutes:15,castingProxyUrl:url,proxySharedSecret:'fixture'});
  if(path==='iptv'){
    const health={outsideLg:()=>({playsOn:'all',order:[channel.source],aac:()=>true,convert:()=>false}),view:()=>({})};
    registerIptvHls(app,db,health,hls,{now:()=>now});
    registerIptvPlayback(app,db,health);
  }
  const store={endDeviceRules:empty,deviceRules:empty,allowedDevices:empty,areas:empty,codesById:empty,
    listPlans:empty,fairUse:async()=>({busy:[],standard:[]}),purgeUsageBefore:empty,activeSessions:async()=>[session]};
  const wifi=new WifiReconciler(store,new HttpPortalClient({url}),{error:({error})=>{
    if(!/Portal temporarily unavailable/.test(error.message))throw error;
  }},()=>new Date(now),x);
  const controls=roomControls({ROOM_CONTROL_URL:url,ROOM_CONTROL_TOKEN:'fixture',
    ROOM_CONTROL_MAP:'{"101":{"lights":{"Cove":"light.cove"}}}'},x);
  const report=()=>x.report({services:[],conditions:[],skipped:[],events:[],recovery:'active'});
  async function action(key){
    if(path==='cast'){
      const paired=await post('/api/pair',{roomNumber:'101',pairingCode:'1234',guestDeviceId:key,discoveryReceipt:true});
      if(paired.status===503){assert.equal(session.status,'TERMINATED');return false;}
      assert.equal(paired.status,201);assert.ok(registered);
      const {guestSessionId,proxyToken,chromecastIp,roomNumber}=paired.data;
      const receipt=await post('/api/sessions/:guestSessionId/discovered',{roomNumber,chromecastIp,retried:false},
        {params:{guestSessionId},query:{guestDeviceId:key},headers:{authorization:'Bearer '+proxyToken}});
      assert.equal(receipt.status,204);return true;
    }
    if(path==='iptv'){
      const watch=await post('/api/iptv/watch',{channelId:channel.id},{query:{measure:'1'}});
      if(watch.status===503)return false;
      assert.ok(started&&watch.data.traceId&&watch.data.url.endsWith('/index.m3u8'));
      for(const [file,expected] of [['index.m3u8',Buffer.from(playlist)],['seg1.ts',segment]]){
        const stream=await hls.fetchFile(channel.id,file);
        const chunks=[];for await(const chunk of stream.body)chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks),expected);
      }
      const result=await post('/api/iptv/playback',{event:'started',channelId:'news',source:'primary',traceId:watch.data.traceId});
      assert.equal(result.status,204);return true;
    }
    if(path==='wifi'){
      session={id:key,mac,ip,expiresAt:new Date(now+60000),startedAt:new Date(now),downKbps:8000,upKbps:2000};
      x.begin('wifi',key);
      const success=await wifi.runChecked();
      assert.equal(success,grant);return success;
    }
    assert.ok(await controls.send('101',{type:'light',name:'Cove',on:true}));
    if(mode==='healthy')await controls.snapshot('101');
    now=start+10000;
    // Independent read-only witness. It never touches the controller's state.
    const witness=await fetch(url+'/api/states/light.cove',{headers:{'x-lab-observe':'1'}});
    if((await witness.json()).state==='on')stats.probeMatches++;
    await x.recoverSilent();
    now=start+15000;await x.recoverSilent();
    now=start+61000;report();
    return !!x.fleet([]).events.find(e=>e.at>=start&&e.result==='recovered')||mode==='healthy';
  }
  const wallClock=Date.now;
  if(path==="room")Date.now=()=>now; // include room bridge circuit-breaker time
  try{
    for(let hour=1;hour>=0;hour--)for(let i=0;i<8;i++){
      start=now=end-hour*3600000-(8-i)*(path==='room'?70000:21000);
      attempt=0;grant=registered=started=false;
      stats.actions++;
      if(await action('guest-'+hour+'-'+i))stats.confirmed++;
    }
    now=end-1;report();
    const {events,...journey}=x.fleet([]);
    stats.holds=journey.paths.find(p=>p.id===path).holds;
    const history=x.history(now);
    assert.equal(history.rows.reduce((n,r)=>n+r.confirmed,0),stats.confirmed);
    assert.equal(history.rows.reduce((n,r)=>n+r.confirmed+r.failed+r.timedOut,0),stats.actions);
    return {stats,journey,history};
  }finally{
    Date.now=wallClock;
    for(const fn of close)await fn();
    server.close();server.closeAllConnections();
  }
}

// A delayed observation must never follow a replacement command, a revoked
// retry policy or an absent reading. Check two concurrent monitor ticks too.
async function followupGuards(Experience){
  for(const test of ['replace','cancel','disabled','unknown','offline','expired','overlap']){
    let now=0,reads=0,enabled=true;
    const x=new Experience(()=>now,()=>enabled);
    const read=async()=>{
      reads++;
      if(test==='offline')return false;
      return !!x.readback('light')(test==='unknown'?'unknown':'off',{},true);
    };
    const start=()=>x.begin('room','light',state=>state==='on','101',read);
    start();now=10000;await x.recoverSilent();
    assert.equal(reads,1);
    if(test==='replace')start();
    if(test==='disabled')enabled=false;
    if(test==='cancel')x.cancel('room','light');
    now=test==='expired'?21000:15000;
    await Promise.all([x.recoverSilent(),x.recoverSilent()]);
    await x.recoverSilent();
    assert.equal(reads,test==='overlap'?2:1,test);
  }
  console.log('ROOM GUARDS COMPLETE');
}

for(const path of ['cast','iptv','wifi','room']){
  const profile=profiles.find(p=>p.endsWith('-'+path));
  for(const role of vm==='candidate'&&profile?['candidate','rollback']:['baseline']){
    const file=role==='baseline'?'experience.mjs':profile+'-'+role+'.mjs';
    const {Experience}=await import('./'+file);
    if(path==='room'&&role==='candidate')await followupGuards(Experience);
    const modes=['fault','healthy','offline'];
    if(profiles.length&&path==='room')modes.push('slow'); // state changes after the first check
    for(const mode of modes){
      const {stats,journey,history}=await probe(Experience,path,mode);
      console.log('DRILL '+JSON.stringify({path,role,mode,digest:sha(file),stats,...(!profiles.length&&{journey,history})}));
    }
  }
}
