import type {PrismaClient} from "@prisma/client";
import type {DeviceManagerCall} from "./device-routes.js";
import {pendingScreen} from "./guest-services/turnover.js";

type Receiver = {
  id:string; room:string|null; live:boolean; casting:boolean; checkoutPending?:boolean;
  test:{at:number;ok?:boolean;step?:string|null}|null; reasons?:string[]; days?:{cuts:number}[];
};

const steps = {
  reach:"Check receiver power, VLAN paths and access points.",
  open:"Check upstream connectivity and DNS for the receiver network.",
  play:"Check access to the hotel test clip from the TV network.",
  steady:"Check stream delivery, Wi-Fi congestion and packet loss.",
};
export function sharedTestFailures(devices:Receiver[], at:number) {
  return Object.entries(steps).flatMap(([step,hint])=>{
    const rooms=new Map<string,string>();
    for (const {id,room,test} of devices) {
      if (room && test?.ok===false && test.step===step && at>=test.at && at-test.at<30*60000)
        rooms.set(room,id);
    }
    return rooms.size<3 ? [] : [{step,hint,rooms:Array.from(rooms,([room,id])=>({room,id}))}];
  });
}

export async function currentReceivers(call:DeviceManagerCall, now:()=>number) {
  const {status,body}=await call("GET","casting/quality");
  const reading=body as {at:number;devices:Receiver[]}|null;
  if(status!==200 || !reading || !Number.isFinite(reading.at) || Math.abs(now()-reading.at)>90_000 || !Array.isArray(reading.devices))
    throw Error("No current receiver inventory");
  return reading;
}

// Controller scheduling and manual operations use the same evidence. Never
// assume a guest has left solely because their expected departure time passed.
export async function testInventory(db:PrismaClient, call:DeviceManagerCall, now:()=>number, target?:string) {
  const reading=await currentReceivers(call,now);
  const devices=target===undefined ? reading.devices : reading.devices.filter(d=>d.id===target);
  const blocked=new Set(reading.devices.filter(d=>d.checkoutPending || d.casting!==false).map(d=>d.room));
  const rooms=await db.room.findMany({
    where:{isActive:true,meeting:false,...(target!==undefined?{roomNumber:{in:devices.flatMap(d=>d.room?[d.room]:[])}}:{}),
      guestDisplayName:null,reservationId:null,guestFirstName:null,guestLastName:null,
      castSessions:{none:{status:"ACTIVE",expiresAt:{gt:new Date(now())}}},tvs:{none:pendingScreen}},
    select:{roomNumber:true},
  });
  const empty=new Set(rooms.map(r=>r.roomNumber));
  const entries=devices.map(d=>({device:d,hold:
    !d.room ? "Assign this receiver to a room first." :
    blocked.has(d.room) ? "Wait for playback and checkout cleanup to finish in this room." :
    !empty.has(d.room) ? "Wait for a vacant room with no active sessions or pending TV resets." :
    d.live!==true ? "Wait for the receiver to reconnect." : null}));
  return {entries,incidents:sharedTestFailures(reading.devices,reading.at)};
}

export async function safeToTest(db:PrismaClient, call:DeviceManagerCall, id:string, expectedRoom?:string) {
  const {entries:found}=await testInventory(db,call,Date.now,id);
  if(found.length!==1 || (expectedRoom!==undefined && found[0].device.room!==expectedRoom))
    return "Confirm the receiver and room assignment first.";
  return found[0].hold;
}

// Recheck at dispatch, even if the schedule or browser saw a vacant room earlier.
export function guardCastTests(db:PrismaClient, call:DeviceManagerCall):DeviceManagerCall {
  return async (method,path,...rest)=>{
    const test=method==="POST" && /^casting\/test\/([^/?]+)(?:\?.*)?$/.exec(path);
    if(test) {
      const message=await safeToTest(db,call,decodeURIComponent(test[1])).catch(()=>"Cannot confirm receiver and room status. Try again when monitoring reconnects.");
      if(message) return {status:409,body:{message}};
    }
    return call(method,path,...rest);
  };
}
