export type TunerEvent =
  | { type: "playing" }
  | { type: "failed"; reason: "tune_failed" | "no_signal" }
  | { type: "key"; key: "ChannelUp" | "ChannelDown" | "Back" | `Digit${number}` };

export interface Tuner {
  tune(source: string): void;
  stop(): void;
  subscribe(cb: (e: TunerEvent) => void): () => void;
}
