// RTP sequence loss and MPEG-TS continuity loss are different measurements.
// For UDP the 4-bit continuity counter can only give an estimate.
export class Transport {
  private packets = 0;
  private missing = 0;
  private readonly counters = new Map<number,number>();
  private readonly gaps = new Set<number>();
  private highest?: number;
  private clockId?: number;
  private last?: {time:number; stamp:number};
  private timings = 0;
  private variation = 0;
  private total = 0;

  constructor(private rtp:boolean) {}

  private timing(time:number, stamp:number) {
    if (this.last) {
      const delta = stamp - this.last.stamp;
      const modulo = this.rtp ? 2**32 : 2**33;
      const ticks = delta < -modulo/2 ? delta+modulo : delta;
      // Both clocks are expressed in 90 kHz ticks. Ignore clock discontinuities.
      if (ticks >= 0 && ticks < 90000) {
        const error = Math.abs(time - this.last.time - ticks/90);
        this.variation += (error - this.variation)/16;
        this.total += this.variation;
        this.timings++;
      }
    }
    this.last = {time,stamp};
  }

  push(buf:Buffer, range:[number,number], time:number) {
    if (this.rtp) {
      const id = buf.readUInt32BE(8);
      if (id !== this.clockId) {
        this.clockId = id;
        this.highest = this.last = undefined;
        this.gaps.clear();
      }
      const seq = buf.readUInt16BE(2);
      if (this.highest !== undefined) {
        const diff = (seq - this.highest) & 65535;
        if (!diff) return;
        if (diff >= 65536 - 128) {
          if (this.gaps.delete(seq)) { this.missing--; this.packets++; }
          return;
        }
        if (diff <= 3000) {
          this.missing += diff - 1;
          // Keep only the last 128 positions open for reordering.
          for (const old of this.gaps) if (((seq-old)&65535)>128) this.gaps.delete(old);
          for (let i=1;i<Math.min(diff,129);i++) this.gaps.add((seq-i)&65535);
        } else {
          this.last = undefined;
          this.gaps.clear();
        }
      }
      this.highest = seq;
      this.packets++;
      this.timing(time,buf.readUInt32BE(4));
      return;
    }
    for(let i=range[0];i<range[1];i+=188) {
      const pid=((buf[i+1]&31)<<8)|buf[i+2];
      if (pid===8191) continue;
      const flags=buf[i+3];
      if ((flags&32) && buf[i+4]>0) {
        if (buf[i+5]&128) {
          this.counters.delete(pid);
          if (pid===this.clockId) this.last=undefined;
        }
        if ((buf[i+5]&16) && buf[i+4]>=7 && (this.clockId===undefined || this.clockId===pid)) {
          this.clockId=pid;
          this.timing(time,buf.readUInt32BE(i+6)*2+(buf[i+10]>>7));
        }
      }
      if (!(flags&16)) continue; // adaptation-only packets do not increment CC
      const cc=flags&15;
      const prev=this.counters.get(pid);
      if (prev===cc) continue;
      if (prev!==undefined) this.missing+=(cc-prev-1)&15;
      this.counters.set(pid,cc);
      this.packets++;
    }
  }

  result() {
    const round=(n:number)=>Math.round(n*100)/100;
    return { method:this.rtp ? "RTP" as const : "TS" as const, packets:this.packets, missing:this.missing,
      lossPct:this.packets>=32 ? round(100*this.missing/(this.packets+this.missing)) : null,
      jitterMs:this.timings>=12 ? round(this.total/this.timings) : null };
  }
}
