import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {prisma as db} from '../../../backend/dist/db.js';
import {claim,finish,scan} from '../../../backend/dist/fleet/improvements.js';
import {hourly,saveHours} from '../../../backend/dist/fleet/history.js';
import {summary} from '../../../backend/dist/fleet/journeys.js';
import {buildPatch,compile,currentPatch,hash,source,validateCode} from '../../../backend/dist/fleet/code-review.js';
import {compare} from './code-worker.mjs';
import {bundle} from './drill-bundle.mjs';

const [fixture,out]=process.argv.slice(2);
assert.match(process.env.DATABASE_URL??'',/^postgresql:\/\/postgres:[0-9a-f]{48}@127\.0\.0\.1:\d+\/aurora_fault_drill$/);
const here=fileURLToPath(new URL('.',import.meta.url));
const end=Math.floor(Date.now()/3600000)*3600000;
const expected=hash(compile(source()));
const paths=['cast','iptv','wifi','room'];
const save=(name,data)=>writeFileSync(join(out,name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const read=file=>readFileSync(file,'utf8');
const key=r=>[r.path,r.mode,r.role].join('/');
const temp=mkdtempSync(join(tmpdir(),'aurora-drill-'));

function run(name,results=[]){
  const work=join(temp,name);
  mkdirSync(work);
  const profiles=results.map(r=>r.profile);
  writeFileSync(join(temp,'jobs.json'),JSON.stringify({end,profiles}));
  for(const result of results){
    const {profile,expression}=result;
    const {candidate,patch,rollback}=buildPatch(profile,expression);
    // compare() applied and reversed the patch in a scratch tree. Repeat
    // from source for the service replay and compare each executed digest.
    const dir=join(temp,'tree',profile);
    mkdirSync(join(dir,'backend/src/alerts'),{recursive:true});
    const file=join(dir,'backend/src/alerts/experience.ts');
    writeFileSync(file,source());
    for(const [role,diff,content] of [['candidate',patch,candidate],['rollback',rollback,source()]]){
      execFileSync('/usr/bin/git',['apply','--whitespace=error','-'],{cwd:dir,input:diff,
        env:{PATH:'/usr/bin:/bin',GIT_CEILING_DIRECTORIES:dir,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});
      assert.equal(read(file),content);
      writeFileSync(join(temp,profile+'-'+role+'.mjs'),compile(read(file)));
    }
  }
  console.log('Starting isolated pair:',name);
  try{
    execFileSync('/bin/bash',[join(here,'compare.sh'),fixture,work,temp],{timeout:145000});
  }finally{
    for(const vm of ['baseline','candidate']){
      try{copyFileSync(join(work,vm+'.log'),join(out,name+'-'+vm+'.log'));}catch{}
    }
  }
  const logs=['baseline','candidate'].map(vm=>{
    const log=read(join(out,name+'-'+vm+'.log'));
    assert.ok(log.includes('REVIEW COMPLETE')&&!log.includes('REVIEW FAILED'));
    if(vm==='candidate'&&results.length)assert.ok(log.includes('ROOM GUARDS COMPLETE'));
    const rows=log.split(/\r?\n/).filter(l=>l.startsWith('DRILL ')).map(l=>JSON.parse(l.slice(6)));
    const roles=vm==='baseline'||!results.length?['baseline']:['candidate','rollback'];
    assert.equal(rows.length,roles.length*(results.length?13:12));
    assert.equal(new Set(rows.map(key)).size,rows.length);
    for(const row of rows){
      assert.ok(roles.includes(row.role)&&paths.includes(row.path)&&(['healthy','offline','fault'].includes(row.mode)||(results.length&&row.mode==='slow'&&row.path==='room')));
      const receipt=results.find(r=>r.profile.endsWith('-'+row.path))?.receipts.find(r=>r.role===row.role);
      assert.equal(row.digest,results.length?receipt.digest:expected);
      assert.equal(row.stats.actions,16);
    }
    return rows;
  });
  if(!results.length){
    const normalize=rows=>rows.map(r=>({...r,history:r.history.rows}));
    assert.deepEqual(normalize(logs[0]),normalize(logs[1]));
    return logs[0];
  }
  return logs.flat();
}

// No injected scenario, hotel, profile or proposed fix goes into this call.
// A constrained classification must also agree with the measured evidence.
const classes=['healthy','persistent outage','transient 503 with cooldown blocking retries',
  'verification after bridge availability window','inconclusive'];
async function diagnose(stats){
  const {endpoint,actions,confirmed,first503,retryOK,holds,reads,probeMatches,checkAt,unavailable}=stats;
  const facts=[endpoint,confirmed+' of '+actions+' guest actions confirmed.'];
  if(first503)facts.push(first503+' initial requests returned HTTP 503. '+retryOK+' retries succeeded.');
  if(holds)facts.push(holds+' retries blocked by cooldown after previous success.');
  if(reads){
    const timeline=[[10000,probeMatches+' successful independent checks'],[checkAt[0],unavailable+' of '+reads+' controller checks failed']];
    for(const [at,event] of timeline.sort((a,b)=>a[0]-b[0]))facts.push('At '+at+' ms: '+event+'.');
    if(probeMatches>0&&unavailable>0&&Math.min(...checkAt)>10000)facts.push('Independent checks succeeded before controller reads failed.');
  }
  const options=['A','B','C','D','E'];
  const response=await fetch('http://127.0.0.1:11434/api/generate',{method:'POST',redirect:'error',
    headers:{'content-type':'application/json'},signal:AbortSignal.timeout(30000),
    body:JSON.stringify({model:'gemma3:4b',stream:false,options:{temperature:0,num_predict:40},
      prompt:'Classify this incident. Choose one letter. A: healthy, all actions confirmed. '+
        'B: sustained outage, zero confirmations and zero successful independent checks or retries. '+
        'C: transient HTTP errors, some retries succeed and others blocked by cooldown. '+
        'D: bridge verification too late, independent reads succeeded before controller reads failed. '+
        'E: insufficient evidence.\nObserved: '+facts.join(' ')+'\nAnswer with one letter.',
      format:{type:'object',properties:{answer:{type:'string',enum:options}},required:['answer'],additionalProperties:false}})});
  assert.ok(response.ok);
  const {answer}=JSON.parse((await response.json()).response);
  const cause=classes[options.indexOf(answer)];
  assert.ok(cause);
  return cause;
}

async function ingest(sample){
  const id=randomUUID();
  await db.$transaction(async tx=>{
    // Exercise real ingestion rules in a fresh throwaway database only.
    await tx.fleetHotel.create({data:{id,region:'Lab',name:'Fixture '+id,keyHash:hash(randomUUID()),
      received:new Date(end-1),healthReport:{journeys:summary.parse(sample.journey)}}});
    const history=hourly.parse(sample.history);
    await saveHours(tx,id,false,history);
    await saveHours(tx,id,false,history); // repeated heartbeat must be idempotent
  });
  return id;
}

async function main(){
  assert.equal(await db.fleetHotel.count(),0);
  assert.equal(await db.fleetImprovement.count(),0);
  await bundle(temp);
  copyFileSync(join(here,'drill-probe.mjs'),join(temp,'replay.mjs'));
  const initial=run('discovery');
  const diagnoses=[];
  const ids=new Map();
  const classified=new Map();
  for(const sample of initial){
    const cause=await diagnose(sample.stats);
    classified.set(sample,cause);
    console.log(sample.path,sample.mode,cause);
    diagnoses.push({key:key(sample),cause,endpoint:sample.stats.endpoint});
    save('diagnosis-'+sample.path+'-'+sample.mode+'.json',{cause,stats:sample.stats});
    const isRoom=sample.path==='room';
    const expectedClass=sample.mode==='healthy'?0:sample.mode==='offline'?1:isRoom?3:2;
    assert.equal(cause,classes[expectedClass]);
    const s=sample.stats;
    if(expectedClass===0)assert.equal(s.confirmed,s.actions);
    if(expectedClass===1)assert.equal(s.confirmed+s.retryOK+s.probeMatches,0);
    if(expectedClass===2)assert.ok(s.first503===s.actions&&s.holds>0&&s.retryOK===s.confirmed&&s.confirmed>0);
    if(expectedClass===3)assert.ok(s.probeMatches===s.actions&&s.unavailable===s.actions&&s.checkAt.every(n=>n===15000));
  }
  // Keep outages in a separate lease. A passing patch for a different
  // property must never count as an outage repair just because profiles match.
  const actionable=r=>[classes[2],classes[3]].includes(classified.get(r));
  for(const r of initial.filter(r=>!actionable(r)))ids.set(await ingest(r),r);
  const when=new Date(end);
  await scan(db,when);
  for(const r of await db.fleetImprovement.findMany())assert.equal(ids.get(r.hotelId).mode,'offline');
  const blocked=await claim(db,new Date(),true);
  if(blocked)assert.equal((await finish(db,blocked.lease,[])).passed,0);
  for(const r of initial.filter(actionable))ids.set(await ingest(r),r);
  assert.equal(await scan(db,when),4);
  assert.equal(await scan(db,when),0);
  const batch=await claim(db,new Date(),true);
  assert.equal(batch.rows.length,4);
  for(const row of await db.fleetImprovement.findMany({where:{lease:batch.lease}})){
    const {path,mode}=ids.get(row.hotelId);
    assert.equal(mode,'fault');
    assert.equal(row.profile,(path==='room'?'early-':'burst-')+path);
    assert.equal(row.evidence.hours,2);
    assert.equal(row.evidence.code,true);
  }
  console.log('Running local model, TypeScript checks and retry policy comparison');
  const results=await compare(fixture,batch.rows);
  assert.equal(results.length,4);
  for(const r of results)assert.ok(validateCode(r.profile,[r],expected));
  const replay=run('verification',results);
  const matrix=[];
  for(const before of initial){
    const {path,mode}=before;
    const get=role=>replay.find(r=>r.path===path&&r.mode===mode&&r.role===role).stats;
    const base=get('baseline'),after=get('candidate'),undo=get('rollback');
    assert.deepEqual(base,before.stats);
    assert.deepEqual(undo,base);
    if(mode==='fault'){
      assert.ok(after.confirmed>base.confirmed);
      assert.equal(after.confirmed,after.actions);
      if(path==='room')assert.ok(after.reads===after.actions&&after.checkAt.every(t=>t===10000));
      else assert.ok(after.first503===after.actions&&after.retryOK===after.actions&&after.holds===0);
    }else{
      assert.equal(after.confirmed,base.confirmed);
      assert.equal(after.writes,base.writes);
      assert.equal(after.reads,base.reads);
    }
    if(path==='room')assert.equal(after.writes,after.actions);
    else assert.ok(after.writes<=2*after.actions);
    matrix.push({path,mode,base,after,undo});
  }
  const slow=role=>replay.find(r=>r.path==='room'&&r.mode==='slow'&&r.role===role).stats;
  const base=slow('baseline'),after=slow('candidate'),undo=slow('rollback');
  assert.deepEqual(undo,base);
  assert.equal(base.confirmed,base.actions);
  assert.equal(after.writes,base.writes);
  assert.ok(after.reads<=2*base.actions);
  if(after.confirmed===base.confirmed)assert.deepEqual(after.checkAt,Array.from({length:base.actions},()=>[10000,15000]).flat());
  matrix.push({path:'room',mode:'slow',base,after,undo});
  const withheld=after.confirmed<base.confirmed?['early-room']:[];
  const accepted=results.filter(r=>!withheld.includes(r.profile));
  assert.deepEqual(await finish(db,batch.lease,accepted),{tested:4,passed:accepted.length});
  for(const profile of withheld){
    const row=await db.fleetImprovement.findUniqueOrThrow({where:{id:batch.rows.find(r=>r.profile===profile).id}});
    assert.equal(row.state,'failed');
    assert.equal(row.results,null);
    console.warn(profile,'withheld due to slower confirmations');
  }
  const reviews=await db.fleetImprovement.findMany({where:{state:'review'}});
  assert.equal(reviews.length,accepted.length);
  for(const r of reviews){
    assert.equal(r.reviewedBy,null);
    assert.ok(currentPatch(r.profile,r.results,r.results.code.id));
    const events=await db.auditEvent.findMany({where:{target:r.id}});
    assert.deepEqual(events.map(e=>e.route.split('/').at(-1)).sort(),['queued','submitted','testing']);
    writeFileSync(join(out,r.profile+'.patch'),r.results.code.patch);
    writeFileSync(join(out,r.profile+'.rollback.patch'),r.results.code.rollback);
  }
  assert.equal(await db.fleetTask.count(),0);
  assert.equal(await db.fleetImprovement.count({where:{state:'approved'}}),0);
  save('evidence.json',{end,expected,diagnoses,matrix,reviews,results,withheld,blocked:blocked?.rows.length??0,
    audit:await db.auditEvent.findMany(),tasks:0});
  console.table(matrix.map(({path,mode,base,after,undo})=>({path,mode,baseline:base.confirmed,candidate:after.confirmed,rollback:undo.confirmed})));
  console.log(reviews.length,'reviews pending in the disposable lab. No deployment tasks.');
}
try{await main();}finally{await db.$disconnect();rmSync(temp,{recursive:true,force:true});}
