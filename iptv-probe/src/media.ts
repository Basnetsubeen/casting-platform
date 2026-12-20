import { spawn } from "node:child_process";

export type Media = {
  blackoutMs?:number;
  picture:"moving"|"black"|"frozen"|"absent"|"unchecked";
  sound:"present"|"silent"|"absent"|"unchecked";
};
export const unknown:Media = { picture:"unchecked", sound:"unchecked" };

// Decode only the captured TS. The child cannot open a network input, file,
// or a playlist. A missing decoder or timeout is never a positive fault.
export function inspectMedia(sample:Buffer, live=false):Promise<Media> {
  return inspect(sample,live);
}

function inspect(sample:Buffer | Promise<Buffer>, live:boolean):Promise<Media> {
  return new Promise(resolve=>{
    // A quick sample still needs two independent observations. Four frames
    // per second gives eight measurements over the minimum window.
    const seconds=live ? 1.75 : 3;
    const args = ["-nostdin","-hide_banner","-nostats","-loglevel","info","-threads","1","-filter_threads","1",
      "-protocol_whitelist","pipe","-f","mpegts","-i","pipe:0","-map","0:v:0?","-map","0:a:0?",
      "-vf","fps=4,scale=128:72,format=yuv420p,blackdetect=d="+seconds+":pix_th=0.08,freezedetect=n=-50dB:d="+seconds+",showinfo",
      "-af","aresample=8000,asetnsamples=n=4000:p=0,ashowinfo,silencedetect=noise=-55dB:d="+seconds,
      "-t","7","-threads","1","-f","null","-"];
    const child=spawn("ffmpeg", args, {stdio:["pipe","ignore","pipe"], timeout:Buffer.isBuffer(sample) ? 12000 : 16000, killSignal:"SIGKILL",
      env:{PATH:process.env.PATH, LC_ALL:"C"},
      ...(process.getuid?.()===0 ? {uid:65534,gid:65534} : {})});
    let video=0,audio=0,black=false,frozen=false,silent=false,rest="";
    // Compare actual decoded intervals. A fade followed by a pause, or
    // several short events, must not add up to one continuous blackout.
    const dark:[number,number][]=[],quiet:[number,number][]=[];
    child.stdin.on("error",()=>{}); // decoder can finish before the entire sample
    child.on("error",()=>resolve(unknown));
    child.stderr.setEncoding("utf8").on("data",(chunk:string)=>{
      const lines=(rest+chunk).split("\n");
      rest=lines.pop()!.slice(-500);
      for(const line of lines) {
        if (/^\[Parsed_showinfo_.*\] n:\s*\d+ pts:/.test(line)) video++;
        if (/^\[Parsed_ashowinfo_.*\] n:\s*\d+ pts:/.test(line)) audio++;
        if (/^\[(?:Parsed_)?blackdetect.*black_start:/.test(line)) {
          black=true;
          const match=line.match(/black_start:\s*(\S+)\s+black_end:\s*(\S+)/);
          if(match && dark.length<8) dark.push([Number(match[1]),Number(match[2])]);
        }
        if (/^\[(?:Parsed_)?silencedetect.*silence_end:/.test(line)) {
          const match=line.match(/silence_end:\s*(\S+)\s*\|\s*silence_duration:\s*(\S+)/);
          if(match && quiet.length<8) quiet.push([Number(match[1])-Number(match[2]),Number(match[1])]);
        }
        if (/^\[(?:Parsed_)?freezedetect.*freeze_start:/.test(line)) frozen=true;
        if (/^\[(?:Parsed_)?silencedetect.*silence_start:/.test(line)) silent=true;
      }
    });
    child.on("close",code=>{
      const frames=live ? 8 : 12;
      if (code!==0 || (video<frames && audio<frames/2)) return resolve(unknown);
      let blackoutMs=0;
      if(live && video>=14 && audio>=7 && black && silent) {
        for(const [a,b] of dark) for(const [c,d] of quiet) {
          const overlap=Math.floor(1000*(Math.min(b,d)-Math.max(a,c)));
          if(Number.isFinite(overlap) && overlap<=7000) blackoutMs=Math.max(blackoutMs,overlap);
        }
      }
      resolve({
        ...(blackoutMs>=3500 && {blackoutMs}),
        picture:video===0 ? "absent" : video<frames ? "unchecked" : black ? "black" : frozen ? "frozen" : "moving",
        sound:audio===0 ? "absent" : audio<frames/2 ? "unchecked" : silent ? "silent" : "present",
      });
    });
    if (Buffer.isBuffer(sample)) child.stdin.end(sample);
    else void sample.then(bytes=>{ if (!child.stdin.destroyed) child.stdin.end(bytes); });
  });
}

// Keep decoder work out of the socket callback and limit CPU on busy sites.
export class Decoders {
  private used=0;
  private waiting:(()=>void)[]=[];
  constructor(private decode=inspectMedia) {}
  // Hide process startup behind a live capture when a slot is free.
  // Never queue reservations ahead of samples waiting for a decoder.
  warm() {
    if (this.used>=2 || this.decode!==inspectMedia) return;
    this.used++;
    let supply!:(bytes:Buffer)=>void;
    const pending=new Promise<Buffer>(resolve=>{ supply=resolve; });
    const result=Promise.resolve().then(()=>inspect(pending,true))
      .catch(()=>unknown).finally(()=>this.release());
    return (bytes:Buffer)=>{ supply(bytes); return result; };
  }
  private release() {
    const next=this.waiting.shift();
    if (next) next();
    else this.used--;
  }
  async run(sample:Buffer, live=false) {
    if (this.used>=2) await new Promise<void>(resolve=>this.waiting.push(resolve));
    else this.used++;
    try { return await this.decode(sample, live); }
    catch { return unknown; }
    finally { this.release(); }
  }
}
