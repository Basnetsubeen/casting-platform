import {readFile} from "node:fs/promises";
import {control} from "../src/fleet/control.js";

const [action,arg,...extra] = process.argv.slice(2);
try {
  if (extra.length || !(action==="status" ? !arg : ["get","diff","apply"].includes(action) && arg))
    throw Error("Usage: auroractl status | get UNIT | diff FILE | apply FILE");
  const input = action==="get" || action==="status" ? arg : JSON.parse(await readFile(arg,"utf8"));
  const result = await control(process.env.AURORA_FLEET??"",process.env.AURORA_TOKEN??"",action,input);
  console.log(JSON.stringify(result,null,2));
} catch (e) {
  console.error((e as Error).message);
  process.exitCode=1;
}
