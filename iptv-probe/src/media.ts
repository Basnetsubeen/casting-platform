import { spawn } from "node:child_process";

export type Media = {
  picture:"moving"|"black"|"frozen"|"absent"|"unchecked";
  sound:"present"|"silent"|"absent"|"unchecked";
};
export const unknown:Media = { picture:"unchecked", sound:"unchecked" };

// Decode only the captured TS. The child cannot open a network input, file,
// or a playlist. A missing decoder or timeout is never a positive fault.
export function inspectMedia(sample:Buffer):Promise<Media> {
  return new Promise(resolve=>{
    const args = ["-nostdin","-hide_banner","-nostats","-loglevel","info","-threads","1","-filter_threads","1",
      "-protocol_whitelist","pipe","-f","mpegts","-i","pipe:0","-map","0:v:0?","-map","0:a:0?",
      "-vf","fps=4,scale=128:72,format=yuv420p,blackdetect=d=3:pix_th=0.08,freezedetect=n=-50dB:d=3,showinfo",
      "-af","aresample=8000,asetnsamples=n=4000,ashowinfo,silencedetect=noise=-55dB:d=3",
      "-t","7","-threads","1","-f","null","-"];
    const child=spawn("ffmpeg", args, {stdio:["pipe","ignore","pipe"], timeout:6000, killSignal:"SIGKILL",
      env:{PATH:process.env.PATH, LC_ALL:"C"},
      ...(process.getuid?.()===0 ? {uid:65534,gid:65534} : {})});
    let video=0,audio=0,black=false,frozen=false,silent=false,rest="";
    child.stdin.on("error",()=>{}); // decoder can finish before the entire sample
    child.on("error",()=>resolve(unknown));
    child.stderr.setEncoding("utf8").on("data",(chunk:string)=>{
      const lines=(rest+chunk).split("\n");
      rest=lines.pop()!.slice(-500);
      for(const line of lines) {
        if (/^\[Parsed_showinfo_.*\] n:\s*\d+ pts:/.test(line)) video++;
        if (/^\[Parsed_ashowinfo_.*\] n:\s*\d+ pts:/.test(line)) audio++;
        if (/^\[(?:Parsed_)?blackdetect.*black_start:/.test(line)) black=true;
        if (/^\[(?:Parsed_)?freezedetect.*freeze_start:/.test(line)) frozen=true;
        if (/^\[(?:Parsed_)?silencedetect.*silence_start:/.test(line)) silent=true;
      }
    });
    child.on("close",code=>{
      if (code!==0 || (video<12 && audio<6)) return resolve(unknown);
      resolve({
        picture:video===0 ? "absent" : video<12 ? "unchecked" : black ? "black" : frozen ? "frozen" : "moving",
        sound:audio===0 ? "absent" : audio<6 ? "unchecked" : silent ? "silent" : "present",
      });
    });
    child.stdin.end(sample);
  });
}

// Keep decoder work out of the socket callback and limit CPU on busy sites.
export class Decoders {
  private used=0;
  private waiting:(()=>void)[]=[];
  constructor(private decode=inspectMedia) {}
  async run(sample:Buffer) {
    if (this.used>=2) await new Promise<void>(resolve=>this.waiting.push(resolve));
    else this.used++;
    try { return await this.decode(sample); }
    catch { return unknown; }
    finally {
      const next=this.waiting.shift();
      if (next) next();
      else this.used--;
    }
  }
}
