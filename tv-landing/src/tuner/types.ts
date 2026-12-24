export type TunerEvent =
  | { type: "playing"; traceId?: string; source?: string }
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

export interface Tuner {
  readonly shift?: TimeShift;
  readonly preview?: boolean;
  tune(source: string): void;
  stop(): void;
  subscribe(cb: (e: TunerEvent) => void): () => void;
}
