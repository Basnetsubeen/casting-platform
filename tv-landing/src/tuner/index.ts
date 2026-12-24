import { createHcapTuner, hasHcap } from "./hcap";
import { createStandInTuner } from "./standIn";
import type { Tuner } from "./types";

export type { Shift, TimeShift, Tuner, TunerEvent } from "./types";

let shared: Tuner | undefined;
export function getTuner(): Tuner {
  return (shared ??= hasHcap() ? createHcapTuner() : createStandInTuner());
}
