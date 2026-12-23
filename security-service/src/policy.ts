import { z } from "zod";
import { CATALOG } from "./catalog.js";

const known = new Set(CATALOG.map((a) => a.id));
/** A bare website name. The strict pattern also keeps staff input from adding to an engine rule. */
const site = z.string().trim().toLowerCase().max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/, "Enter a website name such as example.com");
const network = z.strictObject({
  mode: z.enum(["block", "allow"]),
  apps: z.array(z.string().refine((id) => known.has(id), "Unknown app")).max(CATALOG.length),
  sites: z.array(site).max(500),
}).refine((n) => n.mode === "block" || n.apps.length + n.sites.length > 0, "Choose at least one app or website to allow");

export const policySchema = z.strictObject({
  /** off: no threat checks. watch: report only. block: also stop high-confidence threats. */
  threats: z.enum(["off", "watch", "block"]).default("off"),
  /** What happens to internet traffic while the engine isn't running. */
  onFailure: z.enum(["continue", "stop"]).default("continue"),
  autoIsolate: z.boolean().default(false),
  networks: z.record(z.string().regex(/^[a-z0-9]{1,15}$/), network).default({}),
  /** Threat rules staff have silenced after a false alarm. */
  ignored: z.array(z.number().int().positive()).max(1000).default([]),
});
export type Policy = z.infer<typeof policySchema>;
export type NetworkPolicy = z.infer<typeof network>;
export const DEFAULT_POLICY: Policy = policySchema.parse({});

/** True when anything needs the engine. A blocking list with nothing on it does not. */
export const inspects = (p: Policy, ids: string[]) =>
  p.threats !== "off" || ids.some((id) => p.networks[id] && p.networks[id].apps.length + p.networks[id].sites.length > 0);
