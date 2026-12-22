import {expect,it} from "vitest";
import {Transport} from "../src/transport.js";
import {tsRange} from "../src/ts.js";

function rtp(t:Transport,n:number,time=n*10,id=7) {
  const b=Buffer.alloc(200);
  b[0]=128; b[12]=71;
  b.writeUInt16BE(n&65535,2);
  b.writeUInt32BE((n*900)>>>0,4);
  b.writeUInt32BE(id,8);
  t.push(b,tsRange(b,true)!,time);
}

it("counts RTP gaps after reordering, ignores duplicates, wraps and resets on sender changes",()=>{
  const t=new Transport(true);
  for(let i=-20;i<80;i++) if(![1,2,3,20].includes(i)) {
    rtp(t,i);
    if(i===22) {rtp(t,20);rtp(t,20);}
  }
  expect(t.result()).toMatchObject({packets:97,missing:3,lossPct:3,jitterMs:0});
  rtp(t,400,4200,9);
  expect(t.result().missing).toBe(3);
});
it("measures sustained transit variation independently of missing packets",()=>{
  const t=new Transport(true);
  expect(t.result()).toMatchObject({jitterMs:null,lossPct:null});
  for(let i=0;i<120;i++) rtp(t,i,i*75);
  expect(t.result().jitterMs).toBeGreaterThan(50);
  expect(t.result().lossPct).toBe(0);
});
it("tracks UDP payload continuity per PID and respects adaptation, PCR and discontinuities",()=>{
  const t=new Transport(false);
  const push=(n:number,pid=1,flags=16,disc=false)=>{
    const b=Buffer.alloc(188);
    b[0]=71;b[2]=pid;b[3]=flags|(n&15);b[4]=7;b[5]=16+(disc?128:0);
    b.writeUInt32BE(900*n,6);
    t.push(b,[0,188],20*n);
  };
  for(let n=0;n<50;n++){push(n,1,48);push(n,2);push(n,2);}
  push(51,2,32);push(50,2);
  push(60,1,48,true);
  expect(t.result()).toMatchObject({lossPct:0,jitterMs:0});
  push(64,1);
  expect(t.result().missing).toBe(3);
  expect(tsRange(Buffer.alloc(189,71),false)).toBeNull();
});
