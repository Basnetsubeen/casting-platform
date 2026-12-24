import { INNER_NET, INNER_PORT, OPENED_MARK, OPENER_PORT, PRIVATE, TLS_PORTS } from "./address.js";
import type { Network } from "./networks.js";
import { inspects, type Policy } from "./policy.js";

/** Marks a connection the engine has finished with. Bit 31 is unused by portal-service's SITE_MARK. */
export const DONE_MARK = "0x80000000";
const quoted = (names: string[]) => `{ ${names.map((n) => `"${n}"`).join(", ")} }`;

export function nftRuleset({ networks, wans, queues, policy, isolated }: {
  networks: Network[]; wans: string[]; queues: number; policy: Policy; isolated: { mac: string; seconds: number }[];
}): string {
  const lines = [
    "table inet hotelgw_security {}",
    "delete table inet hotelgw_security;",
    "table inet hotelgw_security {",
    "  set isolated {",
    "    type ether_addr; flags timeout;",
    ...(isolated.length ? [`    elements = { ${isolated.map((d) => `${d.mac} timeout ${d.seconds}s`).join(", ")} }`] : []),
    "  }",
    "  chain isolate {",
    "    type filter hook forward priority -20; policy accept;",
    "    ether saddr @isolated drop",
    "  }",
  ];
  if (wans.length && networks.length && inspects(policy, networks.map((n) => n.id))) {
    const inside = quoted(networks.map((n) => n.id)), outside = quoted(wans);
    // `bypass` lets packets through when no engine is listening.
    const queue = `queue ${policy.onFailure === "continue" ? "flags bypass " : ""}to ${queues > 1 ? "0-" + (queues - 1) : "0"}`;
    const opened = networks.filter((n) => n.inner), ports = `{ ${TLS_PORTS.join(", ")} }`;
    if (opened.length)
      lines.push(
        "  chain open {",
        // After the internet line is chosen (-150) and before port forwarding.
        "    type filter hook prerouting priority -140; policy accept;",
        "    ether saddr @isolated accept",
        `    ip daddr { ${PRIVATE.join(", ")} } accept`,
        "    fib daddr type local accept",
        // With nothing listening this rule doesn't match, and the connection goes on closed.
        ...opened.map((n) => `    iifname "${n.id}" ip saddr ${n.subnet} tcp dport ${ports} tproxy ip to 127.0.0.1:${OPENER_PORT} meta mark set meta mark or ${OPENED_MARK} accept`),
        "  }",
        "  chain opened {",
        "    type filter hook input priority 10; policy accept;",
        `    iifname != "lo" accept`,
        `    ip saddr != ${INNER_NET} ip daddr != ${INNER_NET} accept`,
        `    ct mark and ${DONE_MARK} != 0 accept`,
        `    tcp dport ${INNER_PORT} ${queue}`,
        `    tcp sport ${INNER_PORT} ${queue}`,
        "  }",
        "  chain opened_done {",
        "    type filter hook input priority 11; policy accept;",
        `    iifname "lo" meta mark and ${DONE_MARK} != 0 ct mark set ct mark or ${DONE_MARK}`,
        "  }",
      );
    lines.push("  chain inspect {", "    type filter hook forward priority 10; policy accept;");
    if (opened.length) {
      const from = `iifname ${quoted(opened.map((n) => n.id))} oifname ${outside}`;
      // QUIC can't be opened. Browsers use ordinary HTTPS at once when it is refused.
      lines.push(`    ${from} udp dport 443 reject`);
      if (policy.onFailure === "stop") lines.push(`    ${from} ip daddr != { ${PRIVATE.join(", ")} } tcp dport ${ports} drop`);
    }
    for (const n of networks)
      if (policy.networks[n.id]?.mode === "allow")
        lines.push(
          `    iifname "${n.id}" oifname ${outside} tcp dport != { 53, 80, 443 } drop`,
          `    iifname "${n.id}" oifname ${outside} udp dport != { 53, 123, 443 } drop`,
          `    iifname "${n.id}" oifname ${outside} meta l4proto != { tcp, udp, icmp } drop`,
        );
    lines.push(
      `    ct mark and ${DONE_MARK} != 0 accept`,
      `    iifname ${inside} oifname ${outside} ${queue}`,
      `    iifname ${outside} oifname ${inside} ${queue}`,
      "  }",
      // Guests look names up at the gateway itself, so those never reach the forward hook.
      "  chain names {",
      "    type filter hook input priority 10; policy accept;",
      `    iifname ${inside} udp dport 53 ${queue}`,
      "  }",
      "  chain remember {",
      "    type filter hook forward priority 11; policy accept;",
      `    meta mark and ${DONE_MARK} != 0 ct mark set ct mark or ${DONE_MARK}`,
      "  }",
    );
  }
  return [...lines, "}", ""].join("\n");
}
