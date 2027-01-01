import { INNER_NET, INNER_PORT } from "./address.js";
import type { Network } from "./networks.js";
import type { Policy } from "./policy.js";
import { DONE_MARK } from "./nft.js";

export const ENGINE_DIR_DEFAULT = "/var/lib/security-service/engine";
export const EVENTS_SOCKET_DEFAULT = "/run/security-engine/events.sock";

/** `between` is set while a policy has traffic between hotel networks inspected: most signatures only look at what comes from outside, so then every network counts as outside too.
 * Settings for the inspection engine (Suricata). Only alerts and counters leave it, never content. The name a device looked up comes along only while threats are checked (dns-watch.ts). */
export function engineConfig(networks: Network[], policy: Policy, dir = ENGINE_DIR_DEFAULT, socket = EVENTS_SOCKET_DEFAULT, between = false): string {
  const pass = policy.onFailure === "continue", full = policy.depth === "full" || policy.programs.length > 0, opens = networks.some((n) => n.inner);
  return `%YAML 1.1
---
vars:
  address-groups:
    HOME_NET: "[${[...networks.flatMap((n) => [n.subnet, ...(n.six ?? [])]), ...(opens ? [INNER_NET] : [])].join(",")}]"
    EXTERNAL_NET: "${between ? "any" : "!$HOME_NET"}"
    HTTP_SERVERS: "$HOME_NET"
    SMTP_SERVERS: "$HOME_NET"
    SQL_SERVERS: "$HOME_NET"
    DNS_SERVERS: "$HOME_NET"
    TELNET_SERVERS: "$HOME_NET"
    AIM_SERVERS: "$EXTERNAL_NET"
    DC_SERVERS: "$HOME_NET"
    DNP3_SERVER: "$HOME_NET"
    DNP3_CLIENT: "$HOME_NET"
    MODBUS_CLIENT: "$HOME_NET"
    MODBUS_SERVER: "$HOME_NET"
    ENIP_CLIENT: "$HOME_NET"
    ENIP_SERVER: "$HOME_NET"
  port-groups:
    HTTP_PORTS: "${opens ? `[80,${INNER_PORT}]` : 80}"
    SHELLCODE_PORTS: "!80"
    ORACLE_PORTS: 1521
    SSH_PORTS: 22
    DNP3_PORTS: 20000
    MODBUS_PORTS: 502
    FILE_DATA_PORTS: "[$HTTP_PORTS,110,143]"
    FTP_PORTS: 21
    GENEVE_PORTS: 6081
    VXLAN_PORTS: 4789
    TEREDO_PORTS: 3544
default-log-dir: /tmp
default-rule-path: ${dir}
rule-files:
  - apps.rules
  - threats.rules
  - files.rules
  - own.rules
classification-file: /opt/suricata/share/suricata/classification.config
reference-config-file: /opt/suricata/share/suricata/reference.config
stats:
  enabled: yes
  interval: 10
outputs:
  - eve-log:
      enabled: yes
      filetype: unix_stream
      filename: ${socket}
      types:
        - alert:
            payload: no
            packet: no
            metadata:
              app-layer: ${policy.threats !== "off" || policy.lists.length > 0 || policy.own.length > 0 || policy.programs.length > 0}
              flow: false
              rule:
                metadata: true
                raw: false
${opens ? `        # Which opened connection to close. Everything else about a dropped packet is ignored.
        - drop:
            alerts: no
            flows: start
` : ""}        - stats:
            totals: yes
            threads: no
logging:
  default-log-level: notice
  outputs:
    - console:
        enabled: yes
nfq:
  mode: accept
  bypass-mark: ${DONE_MARK}
  bypass-mask: ${DONE_MARK}
  batchcount: 20
  fail-open: ${pass ? "yes" : "no"}
runmode: workers
app-layer:
  protocols:
    tls:
      enabled: yes
      detection-ports:
        dp: 443
      # The rest of an encrypted connection can't be read, so the kernel carries it from there.
      encryption-handling: bypass
    ssh:
      enabled: yes
      encryption-handling: bypass
    quic: { enabled: yes }
    http:
      enabled: yes
      libhtp:
        default-config:
          personality: IDS
          request-body-limit: 100 KiB
          # Read each part of a download before it goes on, not after most of it has arrived.
          http-body-inline: yes
          response-body-limit: ${policy.programs.length ? 0 : full ? "10 MiB" : "100 KiB"}
    http2: { enabled: yes }
    ftp: { enabled: yes }
    smtp: { enabled: yes }
    imap: { enabled: detection-only }
    smb:
      enabled: yes
      detection-ports:
        dp: 139, 445
    dcerpc: { enabled: yes }
    dns:
      tcp:
        enabled: yes
        detection-ports:
          dp: 53
      udp:
        enabled: yes
        detection-ports:
          dp: 53
    tftp: { enabled: yes }
    ike: { enabled: yes }
    krb5: { enabled: yes }
    snmp: { enabled: yes }
    rdp: { enabled: yes }
    rfb:
      enabled: yes
      detection-ports:
        dp: 5900, 5901
    telnet: { enabled: yes }
    bittorrent-dht: { enabled: yes }
# Drops for hidden names depend on an alert rule having seen no name first (apps.ts).
action-order:
  - pass
  - alert
  - drop
  - reject
exception-policy: ${pass ? "pass-flow" : "drop-flow"}
stream:
  memcap: 128 MiB
  checksum-validation: yes
  inline: yes
  bypass: ${full ? "no" : "yes"}
  midstream: true
  midstream-policy: pass-flow
  reassembly:
    memcap: 256 MiB
    depth: ${full ? 0 : "1 MiB"}
flow:
  memcap: 128 MiB
  hash-size: 65536
  prealloc: 10000
defrag:
  memcap: 32 MiB
host:
  memcap: 32 MiB
security:
  limit-noproc: true
  lua:
    allow-rules: false
datasets:
  rules:
    allow-write: false
coredump:
  max-dump: 0
detect:
  profile: medium
  sgh-mpm-caching: no
mpm-algo: auto
spm-algo: auto
pcre:
  match-limit: 3500
  match-limit-recursion: 1500
host-mode: router
`;
}
