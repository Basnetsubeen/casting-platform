export type TunerEvent =
  | { type: "playing"; traceId?: string; source?: string }
  | { type: "failed"; reason: "tune_failed" | "no_signal"; traceId?: string; source?: string }
  | { type: "key"; key: "ChannelUp" | "ChannelDown" | "Back" | `Digit${number}` };

export interface Tuner {
  readonly preview?: boolean;
  tune(source: string): void;
  stop(): void;
  subscribe(cb: (e: TunerEvent) => void): () => void;
}
