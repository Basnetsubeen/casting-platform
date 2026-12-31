import { z } from "zod";

const policy = z.object({ threats: z.enum(["off", "watch", "block"]) });
const modes = z.object({ policy: policy.optional(), standard: policy.optional() });
const report = z.object({
  rules: z.object({ count: z.number().int().positive(), updated: z.number().int().positive() }),
});

// Management can enforce a stronger minimum than the hotel's saved mode.
export function effectiveThreats(input: unknown) {
  const parsed = modes.safeParse(input);
  if (!parsed.success) return;
  const { policy, standard } = parsed.data;
  const levels = [policy?.threats, standard?.threats];
  return levels.includes("block") ? "block" : levels.includes("watch") ? "watch" : policy?.threats;
}

export function ruleProblem(input: unknown, now: number) {
  const mode = effectiveThreats(input);
  const engine = z.object({
    ruleShortfall: z.number().int().positive().nullish(),
    reloadUnconfirmed: z.boolean().optional(),
    traffic: z.object({ loaded: z.number().int().nonnegative(), failed: z.number().int().nonnegative() }).nullish(),
  }).safeParse(input);
  if (engine.success) {
    const { reloadUnconfirmed, traffic } = engine.data;
    if (traffic?.failed) return "rejected";
    if (engine.data.ruleShortfall) return "partial";
    if (reloadUnconfirmed) return "reload";
    if (mode && mode !== "off" && traffic?.loaded === 0) return "empty";
  }
  if (!mode || mode === "off") return;
  const parsed = report.safeParse(input);
  if (!parsed.success) return "missing";
  const age = now - parsed.data.rules.updated;
  if (age < -60_000) return "clock";
  // Daily download, with one extra day for delayed updates.
  if (age > 48 * 3_600_000) return "stale";
}

export const ruleAdvice = {
  partial: "The engine loaded fewer rules than the approved threat policy requires. Check rule counts and the reload log.",
  rejected: "The inspection engine rejected rules. Check the engine log and the last policy change.",
  reload: "The engine has not confirmed the new policy. Check the live reload result.",
  empty: "Threat checking is enabled but the engine reports no loaded rules.",
  missing: "Threat rules are missing or their update time is unknown.",
  clock: "The threat rule timestamp is in the future. Check the appliance clock.",
  stale: "Threat rules have not refreshed in over 48 hours.",
};
