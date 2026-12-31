export type TunerEvent =
  | { type: "playing"; retried?:true; traceId?: string; source?: string }
  | { type: "recovered"; source: string; elapsedMs: number; evidence: "frame" | "audio" | "clock" }
  | { type: "failed"; reason: "tune_failed" | "no_signal"; traceId?: string; source?: string }
  | { type: "key"; key: "ChannelUp" | "ChannelDown" | "Back" | `Digit${number}` };

/** Where the picture is, compared with what is on air. */
export type Shift = { paused: boolean; /** Seconds behind. 0 is live. */ behind: number; /** Seconds a guest can still go back. */ back: number };
/** Pausing and going back in live TV. Only where the hotel allows it and the TV plays through the appliance. */
export interface TimeShift {
  read(): Shift | null;
  toggle(): void;
  skip(seconds: number): void;
  live(): void;
}

export type Sound = { id: string; name: string };
/** The languages of a channel. Only where the TV plays through the appliance and the channel has more than one. */
export interface SoundChoice {
  read(): { list: Sound[]; now: string } | null;
  choose(id: string): void;
}

export interface Tuner {
  /** Subtitles of the channel, with "off" as the first choice. */
  readonly subtitles?: SoundChoice;
  readonly sound?: SoundChoice;
  readonly shift?: TimeShift;
  readonly preview?: boolean;
  tune(source: string): void;
  stop(): void;
  subscribe(cb: (e: TunerEvent) => void): () => void;
}
