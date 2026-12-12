import { createHcapTuner } from "./hcap";
import { createStandInTuner } from "./standIn";
import type { Tuner } from "./types";

export type { Tuner, TunerEvent } from "./types";

let shared: Tuner | undefined;
export function getTuner(): Tuner {
  return (shared ??= "hcap" in window ? createHcapTuner() : createStandInTuner());
}
