// Private veth test only. Each request creates a new TCP + source NAT entry.
import assert from "node:assert/strict";
import { createServer, get } from "node:http";
import { writeFileSync } from "node:fs";
const host = "192.0.2.2", port = 9956;
const lanes = 32, count = 125;
if (process.argv[2] === "outside") {
  let received = 0;
  const server = createServer((req,res) => {
    assert.equal(req.socket.remoteAddress, "192.0.2.1");
    res.end(req.url);
    if (++received === lanes * count * 2) server.close();
  });
  server.listen(port,host,()=>writeFileSync("/tmp/tcp-ready","1"));
} else {
  const elapsed = [];
  await Promise.all(Array.from({length:lanes},async (_,i)=>{
    const localAddress = process.argv[2] + "." + (100+i);
    for(let n=0;n<count;n++) {
      const path = "/" + localAddress + "/" + n;
      const start = performance.now();
      const body = await new Promise((resolve,reject)=>{
        let connected = false;
        const request = get({host, port, path, localAddress, agent:false, signal:AbortSignal.timeout(5000)},res=>{
          let text = "";
          res.on("error",reject);
          res.on("data",chunk=>{ text+=chunk; });
          res.on("end",()=>resolve(text));
        }).on("error",error=>reject(Error("request "+path+", connected="+connected+", complete="+elapsed.length+" "+error.message)));
        request.on("socket",socket=>socket.on("connect",()=>{connected=true;}));
      });
      assert.equal(body,path);
      elapsed.push(performance.now()-start);
    }
  }));
  console.log(JSON.stringify(elapsed.map(Math.round)));
}
