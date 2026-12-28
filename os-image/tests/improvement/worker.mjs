// Operator process on the Mac, never in the Fleet server. No inbound port,
// Docker socket in Fleet, downloaded commands or database credentials in VMs.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const [fixture,mode,...rest]=process.argv.slice(2);
if(!fixture || !["--once","--watch"].includes(mode) || rest.length)throw Error("Expected fixture directory and --once or --watch");
const base=realpathSync(fixture);
const script=fileURLToPath(new URL("./compare.sh",import.meta.url));
const fleet="casting-fleet-local-fleet-api-1";
function send(action,data){
  const raw=execFileSync("docker",["--context","desktop-linux","exec","-i",fleet,"node","dist/fleet/improvement-cli.js",action],{
    input:JSON.stringify(data??{}),encoding:"utf8",timeout:100000,maxBuffer:64000
  });
  return JSON.parse(raw);
}
function run(){
  const batch=send("claim");
  if(!batch)return;
  const out=mkdtempSync(join(tmpdir(),"aurora-review-"));
  let results=[];
  try {
    execFileSync("/bin/bash",[script,base,out],{timeout:170000,stdio:["ignore","ignore","inherit"]});
    const receipts=["baseline","candidate"].flatMap(role=>{
      const log=readFileSync(join(out,role+".log"),"utf8");
      if(!log.includes("REVIEW COMPLETE")||log.includes("REVIEW FAILED"))throw Error("Incomplete appliance replay");
      const lines=log.split(/\r?\n/).filter(line=>line.startsWith("REVIEW {")).map(line=>JSON.parse(line.slice(7)));
      if(lines.length!==6||lines.some(l=>l.role!==role))throw Error("Unexpected appliance results");
      return lines;
    });
    results=receipts;
  } catch {console.error("Isolated comparison failed. Check fixture paths and virtualisation support.");}
  finally {rmSync(out,{recursive:true,force:true});}
  const response=send("finish",{lease:batch.lease,results});
  console.log(new Date().toISOString(),response.tested,"tested",response.passed,"submitted");
  if(!response.tested||response.passed!==response.tested)throw Error("Lab gate failed");
}
do {
  try{run();}catch(e){
    if(mode==="--once")throw e;
    console.error("Lab cycle failed. Retrying in one minute.");
  }
  if(mode==="--watch")await wait(60000);
}while(mode==="--watch");
