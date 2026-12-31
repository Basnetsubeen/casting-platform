import {readFileSync} from "node:fs";
import {prisma} from "../db.js";
import {attachDrill} from "./drill-review.js";

const url=new URL(process.env.DATABASE_URL!);
const action=process.argv[2];
if(process.env.AURORA_CODE_LAB!=="1" || url.hostname!=="fleet-db" || url.pathname!=="/fleet" ||
   !["--check","--attach"].includes(action))throw Error("Expected the local Fleet lab and --check or --attach");
try{
  const {raw,targets}=JSON.parse(readFileSync(0,"utf8"));
  console.log(JSON.stringify(await attachDrill(prisma,raw,targets,action==="--attach")));
}finally{await prisma.$disconnect();}
