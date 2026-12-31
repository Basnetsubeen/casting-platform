// Only validated expressions reach the compiler. The untrusted model cannot
// name a file, process, destination, database row or shell command.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { buildPatch, compile, grammar, hash, source } from "../../../backend/dist/fleet/code-review.js";

const backend=fileURLToPath(new URL("../../../backend/",import.meta.url));
const script=fileURLToPath(new URL("./compare.sh",import.meta.url));
const ts=createRequire(join(backend,"package.json"))("typescript");
const read=path=>readFileSync(path,"utf8");

async function generate(profile,risk){
  const {pattern,task}=grammar(profile);
  const response=await fetch("http://127.0.0.1:11434/api/generate",{
    method:"POST",headers:{"Content-Type":"application/json"},redirect:"error",signal:AbortSignal.timeout(12000),
    body:JSON.stringify({model:"gemma3:4b",stream:false,keep_alive:"2m",options:{temperature:0,num_predict:96},
      prompt:task+" Shared failures or no observed prior recovery: "+(risk?"yes":"no")+". Return only the expression.",
      format:{type:"object",properties:{expression:{type:"string",pattern}},required:["expression"],additionalProperties:false}})
  });
  if(!response.ok||!response.body)throw Error("Local model unavailable");
  let text="";
  for await(const chunk of response.body){
    text+=Buffer.from(chunk).toString();
    if(text.length>32768)throw Error("Model output too large");
  }
  const value=JSON.parse(JSON.parse(text).response);
  if(typeof value?.expression!=="string"||Object.keys(value).length!==1)throw Error("Invalid model output");
  return value.expression;
}

function checkTypes(candidate){
  const path=join(backend,"tsconfig.json");
  const config=ts.readConfigFile(path,ts.sys.readFile);
  const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,backend,{noEmit:true});
  const file=join(backend,"src/alerts/experience.ts");
  const host=ts.createCompilerHost(parsed.options);
  const original=host.readFile;
  host.readFile=name=>resolve(name)===file?candidate:original(name);
  const program=ts.createProgram([file],parsed.options,host);
  const src=program.getSourceFile(file);
  if(!src||src.text!==candidate||config.error||parsed.errors.length||
    program.getSyntacticDiagnostics(src).length||program.getSemanticDiagnostics(src).length)
    throw Error("Candidate did not pass TypeScript checks");
}

function prepare(dir,modules,profile,expression){
  const original=source();
  const patch=buildPatch(profile,expression,original);
  const target=join(dir,"backend/src/alerts");
  mkdirSync(target,{recursive:true});
  const filename=join(target,"experience.ts");
  writeFileSync(filename,original);
  const apply=diff=>execFileSync("/usr/bin/git",["apply","--whitespace=error","-"],{
    cwd:dir,input:diff,env:{PATH:"/usr/bin:/bin",GIT_CEILING_DIRECTORIES:dir,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"}
  });
  apply(patch.patch);
  const candidate=read(filename);
  if(candidate!==patch.candidate)throw Error("Applied candidate differs");
  checkTypes(candidate);
  const baseline=read(join(backend,"dist/alerts/experience.js"));
  if(compile(original)!==baseline)throw Error("Rebuild the backend from this source");
  writeFileSync(join(modules,profile+"-candidate.mjs"),compile(candidate));
  apply(patch.rollback);
  const restored=read(filename);
  if(restored!==original||compile(restored)!==baseline)throw Error("Rollback mismatch");
  writeFileSync(join(modules,profile+"-rollback.mjs"),compile(restored));
  return {profile,expression,baseHash:patch.baseHash,sourceHash:patch.sourceHash,
    patchHash:hash(patch.patch),rollbackHash:hash(patch.rollback)};
}

export async function compare(fixture,rows){
  const dir=mkdtempSync(join(tmpdir(),"aurora-code-"));
  try {
    const modules=join(dir,"modules"),out=join(dir,"vms");
    mkdirSync(modules);mkdirSync(out);
    const proposals=[];
    // A batch shares a conservative setting per path if any site has
    // shared incidents or lacks evidence of a previous recovery.
    const riskByProfile=new Map();
    for(const {profile,risk} of rows){
      grammar(profile);
      riskByProfile.set(profile,Boolean(risk||riskByProfile.get(profile)));
    }
    for(const [profile,risk] of riskByProfile){
      try{
        const expression=await generate(profile,risk);
        proposals.push(prepare(dir,modules,profile,expression));
      }catch{console.error(profile,"generation, type check or inverse patch failed");}
    }
    if(!proposals.length)return [];
    writeFileSync(join(modules,"jobs.json"),JSON.stringify(proposals.map(p=>p.profile)));
    execFileSync("/bin/bash",[script,realpathSync(fixture),out,modules],{timeout:145000,stdio:["ignore","ignore","inherit"]});
    const receipts=["baseline","candidate"].flatMap(vm=>{
      const log=read(join(out,vm+".log"));
      if(!log.includes("REVIEW COMPLETE")||log.includes("REVIEW FAILED"))throw Error("Incomplete comparison");
      const rows=log.split(/\r?\n/).filter(line=>line.startsWith("REVIEW {")).map(line=>JSON.parse(line.slice(7)));
      if(rows.length!==proposals.length*(vm==="baseline"?1:2)||
        rows.some(row=>vm==="baseline"?row.role!=="baseline":!["candidate","rollback"].includes(row.role)))
        throw Error("Unexpected comparison receipts");
      return rows;
    });
    return proposals.map(p=>({...p,receipts:receipts.filter(r=>r.profile===p.profile).map(({profile,...r})=>r)}));
  }finally{
    rmSync(dir,{recursive:true,force:true});
  }
}

function send(action,data){
  const args=["--context","desktop-linux","exec","-i","casting-fleet-local-fleet-api-1","node","dist/fleet/improvement-cli.js",action];
  return JSON.parse(execFileSync("docker",args,{input:JSON.stringify(data??{}),encoding:"utf8",timeout:90000,maxBuffer:64000}));
}

export async function cycle(fixture,exchange=send){
  const batch=exchange("claim-code");
  if(!batch)return;
  let results=[];
  try{results=await compare(fixture,batch.rows);}
  catch{console.error("Appliance comparison incomplete");}
  const response=exchange("finish",{lease:batch.lease,results});
  console.log(response.tested,"tested",response.passed,"submitted");
  if(!response.tested||response.passed!==response.tested)throw Error("Code review gate failed");
}

if(import.meta.main){
  const [fixture,mode,...extra]=process.argv.slice(2);
  if(!fixture||extra.length||!["--watch","--once"].includes(mode))throw Error("Expected fixture path and --watch or --once");
  do{
    try{await cycle(fixture);}catch(e){
      if(mode==="--once")throw e;
      console.error("Code comparison failed. Check the local model, fixture and Fleet version.");
    }
    if(mode==="--watch")await wait(60000);
  }while(mode==="--watch");
}
