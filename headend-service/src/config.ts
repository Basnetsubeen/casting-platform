import { isIPv4 } from "node:net";
import { z } from "zod";

const id = z.string().regex(/^[\w-]{1,40}$/);
// The names end up in the engine's output file, one channel per line, so nothing that could end a line or a field.
const label = z.string().trim().min(1, "Enter a name").max(60).regex(/^[^\p{Cc}/]*$/u, "Leave out slashes and control characters");
const multicast = z.string().refine((v) => isIPv4(v) && +v.split(".")[0] >= 224 && +v.split(".")[0] <= 239, "Enter a multicast address from 224.0.0.0 to 239.255.255.255");
const port = z.number().int().min(1).max(65535);

export const tuning = z.object({
  system: z.enum(["DVBT", "DVBT2", "DVBC", "DVBS", "DVBS2"]),
  /** kHz for every system, as printed on transponder and multiplex lists. */
  frequency: z.number().int().min(47_000).max(13_250_000),
  bandwidth: z.union([z.literal(6), z.literal(7), z.literal(8)]).default(8),
  plp: z.number().int().min(0).max(255).default(0),
  /** Symbols a second. */
  symbolRate: z.number().int().min(1_000_000).max(60_000_000).optional(),
  modulation: z.enum(["auto", "qpsk", "psk_8", "apsk_16", "apsk_32", "qam_16", "qam_32", "qam_64", "qam_128", "qam_256"]).default("auto"),
  polarisation: z.enum(["H", "V", "L", "R"]).default("H"),
  /** DiSEqC switch position. 0 means no switch. */
  satellite: z.number().int().min(0).max(4).default(0),
  lnb: z.enum(["universal", "old-sky"]).default("universal"),
  streamId: z.number().int().min(0).max(255).optional(),
}).superRefine((t, ctx) => {
  const sat = t.system === "DVBS" || t.system === "DVBS2";
  if (sat ? t.frequency < 950_000 : t.frequency > 1_002_000)
    ctx.addIssue({ code: "custom", path: ["frequency"], message: sat ? "Satellite frequencies run from 950 to 13250 MHz" : "This frequency is above the TV band" });
  if ((sat || t.system === "DVBC") && !t.symbolRate) ctx.addIssue({ code: "custom", path: ["symbolRate"], message: "Enter the symbol rate" });
});
export type Tuning = z.infer<typeof tuning>;

const input = z.object({
  id, name: label, enabled: z.boolean(),
  source: z.discriminatedUnion("type", [
    z.object({ type: z.literal("tuner"), adapter: z.number().int().min(0).max(63), frontend: z.number().int().min(0).max(7).default(0), tuning }),
    z.object({ type: z.literal("ip"), address: multicast, port, rtp: z.boolean().default(false), interfaceName: z.string().regex(/^[A-Za-z0-9_.:@-]{1,15}$/).nullable().default(null) }),
  ]),
});
export type Input = z.infer<typeof input>;

const service = z.object({
  id, name: label, inputId: id, sid: z.number().int().min(1).max(65535),
  address: multicast, port,
  /** Taken over on the same address when the first source fails, so no TV has to retune. */
  backup: z.object({ inputId: id, sid: z.number().int().min(1).max(65535) }).nullable().default(null),
});
export type Service = z.infer<typeof service>;

export const config = z.object({
  revision: z.string().max(64),
  output: z.object({
    interfaceName: z.string().regex(/^[A-Za-z0-9_.:@-]{1,15}$/).nullable(),
    ttl: z.number().int().min(1).max(32).default(4), rtp: z.boolean().default(false),
    networkId: z.number().int().min(1).max(65535).default(65281), networkName: label.default("Hotel TV"), provider: label.default("Hotel"),
  }),
  inputs: z.array(input).max(64),
  services: z.array(service).max(500),
}).superRefine((c, ctx) => {
  const inputs = new Map(c.inputs.map((i) => [i.id, i]));
  const twice = (values: string[], message: string) => { if (new Set(values).size !== values.length) ctx.addIssue({ code: "custom", message }); };
  twice(c.inputs.map((i) => i.id), "Two inputs have the same id");
  twice(c.services.map((s) => s.id), "Two channels have the same id");
  twice(c.services.map((s) => s.address + ":" + s.port), "Two channels use the same address");
  twice(c.inputs.flatMap((i) => (i.enabled && i.source.type === "tuner" ? [i.source.adapter + "/" + i.source.frontend] : [])), "Two inputs use the same tuner");
  for (const s of c.services) {
    if (!inputs.has(s.inputId) || (s.backup && !inputs.has(s.backup.inputId))) ctx.addIssue({ code: "custom", message: `${s.name} uses an input that no longer exists` });
    if (s.backup?.inputId === s.inputId) ctx.addIssue({ code: "custom", message: `Choose a different input as the backup for ${s.name}` });
    // An output fed back into an input would loop until the port is full.
    for (const i of c.inputs) if (i.source.type === "ip" && i.source.address === s.address && i.source.port === s.port) ctx.addIssue({ code: "custom", message: `${s.name} would send to the address ${i.name} listens on` });
  }
});
export type Config = z.infer<typeof config>;
export const EMPTY: Config = config.parse({ revision: "", output: { interfaceName: null }, inputs: [], services: [] });

const hz = (t: Tuning) => String(t.system === "DVBS" || t.system === "DVBS2" ? t.frequency : t.frequency * 1000);

export function tuneArgs(adapter: number, frontend: number, t: Tuning): string[] {
  const args = ["-a", String(adapter), "-n", String(frontend), "-5", t.system === "DVBC" ? "DVBC_ANNEX_A" : t.system, "-f", hz(t)];
  if (t.system === "DVBT" || t.system === "DVBT2") args.push("-b", String(t.bandwidth));
  if (t.system === "DVBT2") args.push("-9", String(t.plp));
  if (t.symbolRate && t.system !== "DVBT" && t.system !== "DVBT2") args.push("-s", String(t.symbolRate));
  if (t.modulation !== "auto") args.push("-m", t.modulation);
  if (t.system === "DVBS" || t.system === "DVBS2") {
    args.push("-v", t.polarisation === "H" || t.polarisation === "L" ? "18" : "13", "-S", String(t.satellite), "-8", t.lnb, "-R", "0");
    if (t.streamId !== undefined) args.push("--multistream-id-is-id", String(t.streamId));
  }
  return args;
}

export function engineArgs(i: Input, out: Config["output"], files: { config: string; socket: string }, address: (name: string | null) => string | null): string[] {
  const s = i.source;
  const from = s.type === "ip"
    ? ["-D", `${s.address}:${s.port}${s.rtp ? "" : "/udp"}${address(s.interfaceName) ? "/ifaddr=" + address(s.interfaceName) : ""}`]
    : tuneArgs(s.adapter, s.frontend, s.tuning);
  return [...from, "-c", files.config, "-r", files.socket, "-x", "xml", "-6", "2000", "-7", "5000", "-C", "-e",
    "-N", String(out.networkId), "-M", out.networkName, "-B", out.provider, "-t", String(out.ttl), "-q", "-q"];
}

const field = (s: string) => s.replace(/[\s/]+/g, "_");
/** The engine's channel list for one input. `active` says which source each channel is on right now. */
export function outputFile(c: Config, inputId: string, local: string, active: (s: Service) => "main" | "backup"): string {
  return c.services.flatMap((s, n) => {
    const from = active(s) === "backup" && s.backup ? s.backup : { inputId: s.inputId, sid: s.sid };
    if (from.inputId !== inputId) return [];
    // The service number stays the same on the backup, so a TV sees the same channel.
    const options = [c.output.rtp ? "" : "/udp", `/tsid=${n + 1}`, `/srvname=${field(s.name)}`, from.sid === s.sid ? "" : `/newsid=${s.sid}`].join("");
    return [`${s.address}:${s.port}@${local}${options}\t1\t${from.sid}\n`];
  }).join("");
}
