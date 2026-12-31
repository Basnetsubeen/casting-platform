import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';

const backend=fileURLToPath(new URL('../../../backend/',import.meta.url));
const {build}=createRequire(join(backend,'package.json'))('esbuild');

// Bundle the controller handlers for the offline guest. Replace database
// types and use Node's built-in fetch transport instead of a Unix socket.
export async function bundle(dir){
  const exports={
    'cast-pairing':'registerCastPairing','room-controls':'roomControls',
    'wifi-reconcile':'WifiReconciler','portal-client':'HttpPortalClient',
    'iptv/hls-client':'HlsClient','iptv/hls-routes':'registerIptvHls','iptv/playback':'registerIptvPlayback'
  };
  await build({
    stdin:{contents:Object.entries(exports).map(([path,name])=>'export {' +name+'} from "./'+path+'.ts";').join('\n'),
      resolveDir:join(backend,'src'),loader:'ts'},
    bundle:true,platform:'node',format:'esm',target:'node18',outfile:join(dir,'handlers.mjs'),
    banner:{js:'import {createRequire} from "node:module"; const require=createRequire(import.meta.url);'},
    plugins:[{name:'fixture',setup(api){
      api.onResolve({filter:/^(undici|@prisma\/client)$/},({path})=>({path,namespace:'fixture'}));
      api.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({contents:path==='undici'?
        'export const fetch=globalThis.fetch; export class Agent {constructor(){throw Error("No socket transport")}}':
        'export const Prisma={AnyNull:null};'}));
    }}]
  });
  const segment=execFileSync('ffmpeg',['-nostdin','-loglevel','error','-f','lavfi','-i','testsrc2=size=160x90:rate=25',
    '-t','1','-c:v','mpeg2video','-f','mpegts','pipe:1']);
  execFileSync('ffmpeg',['-loglevel','error','-xerror','-i','pipe:0','-frames:v','1','-f','null','-'],{input:segment});
  writeFileSync(join(dir,'media.mjs'),'export default Buffer.from("'+segment.toString('base64')+'","base64");');
}
