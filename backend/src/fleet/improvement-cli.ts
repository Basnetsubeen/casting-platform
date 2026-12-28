import { z } from "zod";
import { prisma } from "../db.js";
import { claim, finish } from "./improvements.js";

// This command runs inside the trusted Fleet container. No hotel credential,
// guest record or writable host mount is passed to a test appliance.
try {
  const action=process.argv[2];
  if(action==="claim"||action==="claim-code") {
    if(action==="claim-code" && process.env.AURORA_CODE_LAB!=="1") throw Error("Code lab is disabled");
    console.log(JSON.stringify(await claim(prisma,new Date(),action==="claim-code")));
  }
  else if(action==="finish") {
    let text="";
    for await (const chunk of process.stdin) {
      text+=chunk;
      if(text.length>16000)throw Error("Lab payload too large");
    }
    const data=z.strictObject({lease:z.uuid(),results:z.array(z.unknown()).max(12)}).parse(JSON.parse(text));
    console.log(JSON.stringify(await finish(prisma,data.lease,data.results)));
  } else throw Error("Expected claim, claim-code or finish");
} finally { await prisma.$disconnect(); }
