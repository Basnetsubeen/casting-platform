/**
 * Picks rules from the ET Open set (BSD licence, sid 2000000 to 2799999).
 * Left out: rules about ordinary app use, which say more about guests than about attacks, and lists of addresses from
 * other sources with their own terms.
 */
export const RULES_URL = "https://rules.emergingthreats.net/open/suricata-8.0.0/emerging.rules.tar.gz";
export const RULE_FILES = ["attack_response", "coinminer", "current_events", "dos", "exploit", "exploit_kit", "malware",
  "mobile_malware", "netbios", "phishing", "scan", "shellcode", "sql", "web_client", "web_server", "worm"].map((n) => `emerging-${n}.rules`);

const field = (rule: string, name: string) => new RegExp(`[ ,:]${name} (\\w+)`).exec(rule)?.[1];
const bits = (rule: string, verbs: string) =>
  [...rule.matchAll(new RegExp(`(?:flow|x)bits: ?(?:${verbs}), ?([^;,]+)`, "g"))].flatMap((m) => m[1].split(/[|&]/).map((b) => b.trim()));

export function threatRules(source: string, mode: "watch" | "block", ignored: number[]): { text: string; count: number } {
  const skip = new Set(ignored);
  const usable = source.split("\n").filter((line) => {
    if (!line.startsWith("alert ")) return false;
    const sid = Number(/\bsid:(\d+);/.exec(line)?.[1]);
    // Files, scripts and stored lists are ways for a downloaded rule to do more than match.
    return sid >= 2_000_000 && sid < 2_800_000 && !skip.has(sid) && !/\b(?:filestore|lua|luajit|dataset|datarep|iprep)\b\s*[:;]/.test(line);
  });
  const serious = (l: string) => ["Major", "Critical"].includes(field(l, "signature_severity") ?? "") && ["High", "Medium"].includes(field(l, "confidence") ?? "");
  const chosen = usable.filter(serious);
  // A rule may wait for a flag that a quieter rule sets. Bring those along without their alerts.
  const helpers: string[] = [];
  let rest = usable.filter((l) => !serious(l) && /bits: ?(?:set|toggle)/.test(l));
  let wanted = new Set(chosen.flatMap((l) => bits(l, "isset|isnotset")));
  for (let found = rest; found.length; ) {
    found = rest.filter((l) => bits(l, "set|toggle").some((b) => wanted.has(b)));
    helpers.push(...found);
    rest = rest.filter((l) => !found.includes(l));
    wanted = new Set(found.flatMap((l) => bits(l, "isset|isnotset")));
  }
  const drops = (l: string) => mode === "block" && field(l, "confidence") === "High" && !/\bnoalert;/.test(l);
  return {
    count: chosen.length,
    text: [...chosen.map((l) => (drops(l) ? l.replace(/^alert /, "drop ") : l)),
      ...helpers.map((l) => (/\bnoalert;/.test(l) ? l : l.replace(/\)\s*$/, " noalert;)")))].join("\n") + "\n",
  };
}
