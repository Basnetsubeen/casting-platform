import { lines, networksOf, type Plan, type Rule } from "./gateway";
export function zonePreview(
  d: Plan,
  from: string,
  to: string,
  protocol: "tcp" | "udp",
  port: number,
  action: Rule["action"],
) {
  const nets = networksOf(d),
    wan = lines(d);
  const group = (key: string) =>
    key.startsWith("zone:")
      ? (d.securityZones?.find((z) => z.name === key.slice(5))?.members ?? [])
      : key
        ? [key]
        : [];
  const a = group(from),
    b = group(to);
  const rules: Rule[] = [],
    warnings = new Set<string>();
  const stop = (error: string) => ({ error, rules: [] as Rule[], warnings: [] as string[] });
  if (!a.length || !b.length) return stop("Choose a source and destination.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) return stop("Choose a port from 1 to 65535.");
  if (d.rules.length + a.length * b.length > 128) return stop("This selection exceeds the 128 policy limit.");
  for (const src of a)
    for (const dest of b) {
      const source = nets.find((n) => n.id === src),
        target = nets.find((n) => n.id === dest);
      const internet = wan.some((w) => w.portId === dest);
      if (!source || (!target && !internet)) return stop("Select existing networks.");
      if (src === dest) return stop("Overlapping zones cannot be used on both sides.");
      if (target && (source.role === "HOTSPOT" || target.role === "HOTSPOT"))
        return stop("Guest isolation prevents this path.");
      for (const [index, r] of d.rules.entries()) {
        if (r.off || r.from !== src || !(r.to === dest || (internet && wan.some((w) => w.portId === r.to))))
          continue;
        if (
          r.protocol !== "any" &&
          (r.protocol !== protocol || (r.port !== undefined && (port < r.port || port > (r.portEnd ?? r.port))))
        )
          continue;
        if(r.window){
          warnings.add("Policy "+(index+1)+" takes priority during its scheduled hours.");
          continue;
        }
        if (!r.sourceList && !r.destinationList)
          return stop(
            "Policy " + (index + 1) + " already decides " + src + " → " + dest + ". Review its order first.",
          );
        warnings.add("Policy " + (index + 1) + " takes priority for selected addresses.");
      }
      rules.push({
        name: (src + " to " + dest + " " + protocol + " " + port).slice(0, 40),
        from: src,
        to: dest,
        protocol,
        port,
        action,
      });
    }
  return { rules, warnings: [...warnings], error: "" };
}
