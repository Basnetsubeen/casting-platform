import { createProxy } from "../../../casting-proxy/src/app.ts";
import { FormatReader, hasTsPacket } from "../../../iptv-probe/src/ts.ts";
import { nftRuleset } from "../../../portal-service/src/generators.ts";
import { provisionCapacity } from "../../../network-config-service/src/capacity.ts";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createServer, get } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";

const vip = "10.40.0.1", token = "0123456789abcdef";
const sample = readFileSync("program.ts");
const discovery = "/api/proxy/discovery/" + token;
async function gateway(term) {
  const {entries} = JSON.parse(readFileSync("site/var/lib/portal-service/allowlist.json"));
  execFileSync("nft", ["-f","-"], {input:nftRuleset({
    guestIf:"lan",wanIf:"wan",subnet:"10.40.0.0/16",gatewayIp:vip
  },entries)});
  // Stand in for the hotel PMS/receiver and headend. The proxy is production code.
  createServer((req,res) => {
    if (req.url === "/api/sessions/"+token+"/authorize-proxy?guestDeviceId=phone" &&
        req.headers.authorization === "Bearer guest" && req.headers["x-proxy-secret"] === "fixture" &&
        req.headers["x-cast-client-ip"] === "10.40.0.2") {
      return res.end(JSON.stringify({authorized:true,roomNumber:"201",chromecastIp:"10.10.30.20",
        expiresAt:new Date(Date.now()+60000).toISOString()}));
    }
    res.writeHead(403); res.end();
  }).listen(9400,"127.0.0.1");
  const {app} = createProxy({backendUrl:"http://127.0.0.1:9400",sharedSecret:"fixture"});
  await app.listen({host:vip,port:8080});
  createServer((req,res) => {
    res.setHeader("x-term",term);
    res.setHeader("x-path",req.url);
    res.end(sample);
  }).listen(8081,vip,()=>writeFileSync("/tmp/apps","up"));
}
// Drain every response, including the denied discovery.
function read(url, headers={}) {
  return new Promise((resolve,reject) => {
    get(url,{agent:false, headers, signal:AbortSignal.timeout(900)}, res => {
      const parts=[];
      res.on("data",chunk=>parts.push(chunk)).on("error",reject).on("end",()=>
        resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)}));
    }).on("error",reject);
  });
}

async function player() {
  let calls=0, segments=0, denied=0, last=0, gap=0, lowest=Infinity, start=0, term=0, retries=0;
  const request = (proof) => read("http://"+vip+":8080"+discovery,{
    "x-guest-device-id":"phone",authorization:"Bearer "+proof
  });
  const reader = new FormatReader();
  for (;;) {
    const path = "/tv/"+segments+".ts";
    let auth, bad, res, bytes, data;
    try {
      [auth,bad,res] = await Promise.all([request("guest"),request("wrong-room"),
        read("http://"+vip+":8081"+path)]);
      bytes = res.body;
    } catch (error) {
      if (last && (retries%3===0 || performance.now()-last>5000))
        console.log("HA retry",term,Math.round(performance.now()-last),error.code || error.name);
      if (last && performance.now()-last > 20000) throw Error("Media did not recover");
      if (last) retries++;
      await sleep(80);
      continue;
    }
    assert.equal(bad.status,401);
    denied++;
    assert.equal(auth.status,200);
    assert.deepEqual(JSON.parse(auth.body),{roomNumber:"201",chromecastIp:"10.10.30.20"});
    assert.equal(res.status,200);
    assert.equal(res.headers["x-path"],path);
    assert.ok(bytes.equals(sample) && hasTsPacket(bytes,false));
    reader.push(bytes,false);
    assert.equal(reader.get()?.video,"mpeg2");
    assert.equal(reader.get()?.audio,"mp2");
    const now=performance.now();
    if (last) gap=Math.max(gap,Math.round(now-last));
    last=now;
    if (segments === 12) start=now;
    if (start) lowest=Math.min(lowest,Math.round(segments*1000 - (now-start)));
    segments++;
    const epoch=Number(res.headers["x-term"]);
    if (epoch !== term) {
      assert.equal(epoch,term ? term+1 : 7);
      term=epoch;
      calls=0;
    }
    calls++;
    if (calls===3 || calls%10===0) {
      console.log("HA media",JSON.stringify({term,calls,denied,segments,retries,gap,lowest}));
      if (segments>=13 && calls>=(term===9 ? 10 : 3)) writeFileSync("/tmp/player-"+term,"ok");
    }
    if (start) {
      assert.ok(lowest>0,"12 second modelled buffer drained, gap ms "+gap);
      await sleep(Math.max(0,segments*1000-(performance.now()-start)-12000));
    }
  }
}
async function main() {
  assert.match(readFileSync("/proc/cmdline","utf8"),/peak=/);
  switch(process.argv[2]){
    case "gateway": return gateway(process.argv[3]);
    case "provision": console.log("HA provision",await provisionCapacity()); break;
    case "player": return player();
    default: throw Error("Fixture role missing");
  }
}
main().catch(e=>{console.error(e);console.log("HA FAILED");process.exit(1)});
