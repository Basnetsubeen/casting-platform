import { readFileSync,readdirSync } from "node:fs";
import { join } from "node:path";
import { Prisma, type PrismaClient } from "@prisma/client";
import { expect,it } from "vitest";
import { readHours } from "../src/month.js";

it("keeps unsafe SQL execution out of the backend and flags new raw fragments for review",()=>{
  // These internal metric names, indexes and aggregation functions cannot be bound as query values.
  const reviewed:Record<string,number>={
    "capacity.ts":1,"fleet/trends.ts":3,"month.ts":7,"operations-brief.ts":1,"traffic-history.ts":2,"trends.ts":5
  };
  for(const file of readdirSync("src",{recursive:true,encoding:"utf8"})){
    if(!file.endsWith(".ts"))continue;
    const source=readFileSync(join("src",file),"utf8");
    expect(source,file).not.toMatch(/\$(?:query|execute)RawUnsafe\b/);
    expect(source.match(/\bPrisma\s*\.\s*raw\b/g)?.length??0,file).toBeLessThanOrEqual(reviewed[file]??0);
  }
});

it("rejects non-identifier aliases before executing and binds report values separately",async()=>{
  const queries:Prisma.Sql[]=[];
  const db={$queryRaw:(parts:TemplateStringsArray,...args:unknown[])=>{
    queries.push(Prisma.sql(parts,...args));return [];
  }} as unknown as PrismaClient;
  const source={rows:Prisma.sql`"HotelSample"`,names:["guests"],hotels:1,perHour:1,counted:false};
  const run=(names:string[])=>readHours(db,{...source,names},"Australia/Sydney",new Date(0),new Date(1));
  await expect(run(["guest count"])).rejects.toThrow("Invalid metric name");
  expect(queries).toHaveLength(0);
  await run(source.names);
  expect(queries[0].text).not.toContain("Australia/Sydney");
  expect(queries[0].values).toContain("Australia/Sydney");
});
