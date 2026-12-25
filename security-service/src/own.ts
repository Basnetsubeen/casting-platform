import { z } from "zod";

export const OWN_SID = 1_100_000;
/** Ways for a signature to run code, keep files, read lists from disk, rewrite traffic or skip inspection. */
const NEVER = /^(?:lua|luajit|filestore|dataset|datarep|iprep|replace|bypass|noalert|config|tag|include|geoip|filemd5|filesha1|filesha256)$/;
/** We write these ourselves, so a pasted signature loses its own. */
const OURS = /^(?:msg|sid|gid|rev|metadata|classtype|reference|priority)$/;
const HEAD = /^(alert|drop|reject)\s+([a-z0-9]{2,8})\s+(\S+|\[[^\]]*\])\s+(\S+|\[[^\]]*\])\s+(->|<>|=>)\s+(\S+|\[[^\]]*\])\s+(\S+|\[[^\]]*\])\s*\((.*)\)\s*$/;

/** The options between the brackets. A quoted or escaped semicolon doesn't end one. */
export function optionsOf(body: string): string[] | null {
  const out: string[] = [];
  let part = "", quoted = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\\") { part += c + (body[++i] ?? ""); continue; }
    if (c === '"') quoted = !quoted;
    if (c === ";" && !quoted) { if (part.trim()) out.push(part.trim()); part = ""; } else part += c;
  }
  return quoted || part.trim() ? null : out;
}
/** What is wrong with a signature, or null. The engine itself has the last word when it is saved. */
export function problemWith(rule: string): string | null {
  const m = HEAD.exec(rule.trim()), options = m && optionsOf(m[8]);
  if (!m || !options || /[\r\n\0]/.test(rule.trim())) return "Write it on one line, such as: alert tcp $HOME_NET any -> any 23 (flow:to_server;)";
  const bad = options.map((o) => o.split(":")[0].trim().toLowerCase()).find((k) => NEVER.test(k));
  return bad ? `“${bad}” can’t be used in your own signatures` : null;
}
export const ownSchema = z.array(z.strictObject({
  id: z.number().int().min(1).max(9999),
  name: z.string().trim().regex(/^[\p{L}\p{N}][\p{L}\p{N} .,()/&'_-]{0,79}$/u, "Use letters, numbers and spaces for the signature’s name"),
  action: z.enum(["watch", "block"]),
  rule: z.string().max(4000).superRefine((r, c) => { const why = problemWith(r); if (why) c.addIssue({ code: "custom", message: why }); }),
})).max(200, "At most 200 signatures of your own").refine((l) => new Set(l.map((o) => o.id)).size === l.length, "Two signatures have the same number");
export type Own = z.infer<typeof ownSchema>;

export const ownRules = (own: Own) => own.map((o) => {
  const m = HEAD.exec(o.rule.trim())!, options = optionsOf(m[8])!.filter((v) => !OURS.test(v.split(":")[0].trim().toLowerCase()));
  return `${o.action === "block" ? "drop" : "alert"} ${m.slice(2, 8).join(" ")} (msg:"${o.name}"; ${options.map((v) => v + "; ").join("")}sid:${OWN_SID + o.id}; rev:1; metadata:signature_severity Major;)`;
}).join("\n") + "\n";
/** The engine names the line. Staff need the signature's name and the reason. */
export function engineSays(stderr: string, own: Own): string {
  const lines = stderr.split("\n"), line = Number(/at line (\d+)/.exec(stderr)?.[1]), reason = lines.find((l) => /^E: |error/i.test(l) && !/at line|error parsing signature|failed to load|Loading signatures failed/i.test(l))?.replace(/^.*?E: /, "").replace(/^[\w-]+: /, "").slice(0, 200);
  return `“${(own[line - 1] ?? (own.length === 1 ? own[0] : undefined))?.name ?? "A signature"}” was refused by the inspection engine${reason ? ": " + reason : "."}`;
}
