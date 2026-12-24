/**
 * Picks rules from the ET Open set (BSD licence, sid 2000000 to 2799999).
 * Left out: rules about ordinary app use, which say more about guests than about attacks, and lists of addresses from
 * other sources with their own terms.
 */
export const RULES_URL = "https://rules.emergingthreats.net/open/suricata-8.0.0/emerging.rules.tar.gz";
export const RULE_FILES = ["attack_response", "coinminer", "current_events", "dos", "exploit", "exploit_kit", "malware",
  "mobile_malware", "netbios", "phishing", "scan", "shellcode", "sql", "web_client", "web_server", "worm",
  "web_specific_apps", "activex", "adware_pup", "user_agents", "dns", "ftp", "imap", "pop3", "smtp", "snmp", "telnet", "tftp", "rpc", "scada"].map((n) => `emerging-${n}.rules`);

/** What staff see. The prefix of a rule's title says which group it belongs to. */
export const CATEGORIES = [
  { id: "malware", name: "Malware", note: "Infected devices contacting their controllers", prefixes: ["MALWARE", "WORM", "USER_AGENTS", "ADWARE_PUP"] },
  { id: "mobile", name: "Phone malware", note: "Harmful apps on phones and tablets", prefixes: ["MOBILE_MALWARE"] },
  { id: "phishing", name: "Phishing", note: "False sign-in and payment pages", prefixes: ["PHISHING"] },
  { id: "exploits", name: "Exploits", note: "Attempts to break into devices and software", prefixes: ["EXPLOIT", "EXPLOIT_KIT", "SHELLCODE", "NETBIOS", "CURRENT_EVENTS"] },
  { id: "servers", name: "Attacks on websites and servers", note: "Matters for services opened with port forwarding", prefixes: ["WEB_SERVER", "WEB_SPECIFIC_APPS", "SQL"] },
  { id: "browsers", name: "Attacks on browsers", note: "Harmful pages and scripts", prefixes: ["WEB_CLIENT", "ACTIVEX"] },
  { id: "response", name: "Signs of a successful attack", note: "What a compromised system sends back", prefixes: ["ATTACK_RESPONSE"] },
  { id: "mining", name: "Currency mining", note: "Devices used to mine digital currency", prefixes: ["COINMINER"] },
  { id: "scans", name: "Scans and floods", note: "Looking for weak spots, or overloading a service", prefixes: ["SCAN", "DOS"] },
  { id: "other", name: "Mail, files and devices", note: "Mail, file transfer, name lookups and building systems", prefixes: [] },
] as const;
export const CATEGORY_IDS = CATEGORIES.map((c) => c.id) as [string, ...string[]];
export type Action = "off" | "watch" | "block";
/** How staff changed the usual treatment: whole categories first, then single signatures. */
export interface Changes { ignored: number[]; categories: Partial<Record<string, Action>>; signatures: Record<string, "watch" | "block"> }
export interface Signature { sid: number; title: string; category: string; severity: string; confidence: string; cve: string | null }

const field = (rule: string, name: string) => new RegExp(`[ ,:]${name} (\\w+)`).exec(rule)?.[1];
const bits = (rule: string, verbs: string) =>
  [...rule.matchAll(new RegExp(`(?:flow|x)bits: ?(?:${verbs}), ?([^;,]+)`, "g"))].flatMap((m) => m[1].split(/[|&]/).map((b) => b.trim()));

const sidOf = (rule: string) => Number(/\bsid:(\d+);/.exec(rule)?.[1]);
const usableRules = (source: string) => source.split("\n").filter((line) => {
    if (!line.startsWith("alert ")) return false;
    const sid = sidOf(line);
    // Files, scripts and stored lists are ways for a downloaded rule to do more than match.
    return sid >= 2_000_000 && sid < 2_800_000 && !/\b(?:filestore|lua|luajit|dataset|datarep|iprep)\b\s*[:;]/.test(line);
  });
const categoryOf = (rule: string) => {
  const prefix = /msg:"\w+ (\w+)/.exec(rule)?.[1] ?? "";
  return CATEGORIES.find((c) => (c.prefixes as readonly string[]).includes(prefix))?.id ?? "other";
};
/** Every signature staff can look up, including quiet ones that are off unless someone chooses them. */
export const signaturesOf = (source: string): Signature[] => usableRules(source).filter((l) => !/\bnoalert;/.test(l)).map((l) => ({
  sid: sidOf(l), title: /msg:"((?:[^"\\]|\\.)*)"/.exec(l)?.[1].replace(/\\(.)/g, "$1") ?? "", category: categoryOf(l),
  severity: field(l, "signature_severity") ?? "Unknown", confidence: field(l, "confidence") ?? "Unknown", cve: /reference:cve,([\w-]+)/.exec(l)?.[1].replace(/^(?=\d)/, "CVE-") ?? null,
}));
/** What happens on a match. Certain matches are blocked in block mode, the rest reported. */
export function actionOf(s: Pick<Signature, "sid" | "category" | "severity" | "confidence">, mode: "watch" | "block", changes: Changes): Action {
  if (changes.ignored.includes(s.sid)) return "off";
  const own = changes.signatures[s.sid];
  if (own) return own;
  if (!["Major", "Critical"].includes(s.severity) || !["High", "Medium"].includes(s.confidence)) return "off";
  return changes.categories[s.category] ?? (mode === "block" && s.confidence === "High" ? "block" : "watch");
}

export function threatRules(source: string, mode: "watch" | "block", changes: Changes): { text: string; count: number; blocking: number } {
  const usable = usableRules(source), ignored = new Set(changes.ignored), quick = { ...changes, ignored: [] };
  const action = (l: string) => { const sid = sidOf(l); return ignored.has(sid) ? "off" : actionOf({ sid, category: categoryOf(l), severity: field(l, "signature_severity") ?? "", confidence: field(l, "confidence") ?? "" }, mode, quick); };
  const chosen: string[] = [], quiet: string[] = [], blocks = new Set<string>();
  for (const l of usable) { const a = action(l); if (a === "off") quiet.push(l); else { chosen.push(l); if (a === "block" && !/\bnoalert;/.test(l)) blocks.add(l); } }
  // A rule may wait for a flag that a quieter rule sets. Bring those along without their alerts.
  const helpers: string[] = [];
  let rest = quiet.filter((l) => /bits: ?(?:set|toggle)/.test(l));
  let wanted = new Set(chosen.flatMap((l) => bits(l, "isset|isnotset")));
  for (let found = rest; found.length; ) {
    found = rest.filter((l) => bits(l, "set|toggle").some((b) => wanted.has(b)));
    helpers.push(...found);
    rest = rest.filter((l) => !found.includes(l));
    wanted = new Set(found.flatMap((l) => bits(l, "isset|isnotset")));
  }
  return {
    count: chosen.length, blocking: blocks.size,
    text: [...chosen.map((l) => (blocks.has(l) ? l.replace(/^alert /, "drop ") : l)),
      ...helpers.map((l) => (/\bnoalert;/.test(l) ? l : l.replace(/\)\s*$/, " noalert;)")))].join("\n") + "\n",
  };
}
