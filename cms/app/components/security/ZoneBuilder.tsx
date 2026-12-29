import { useState } from "react";
import { lines, networksOf, type Rule } from "../../lib/gateway";
import { zonePreview } from "../../lib/zone-preview";
import { useGateway } from "../gateway/GatewayProvider";
import { Panel, Pick, Num, Text, Tick } from "../gateway/kit";

export function ZoneBuilder() {
  const { plan, update, locked } = useGateway(),
    d = plan!;
  const [name, setName] = useState(""),
    [members, setMembers] = useState<string[]>([]),
    [editing, edit] = useState(""),
    [from, setFrom] = useState(""),
    [to, setTo] = useState(""),
    [protocol, service] = useState<"tcp" | "udp">("tcp"),
    [port, setPort] = useState(443),
    [action, setAction] = useState<Rule["action"]>("drop"),
    [message, notify] = useState("");
  const nets = networksOf(d),
    zones = d.securityZones ?? [],
    wan = lines(d)[0];
  const choices: [string, string][] = [];
  for (const z of zones) choices.push(["zone:" + z.name, "Zone · " + z.name + " (" + z.members.length + ")"]);
  for (const n of nets) choices.push([n.id, n.id + " · " + n.name + " · " + n.subnet]);
  const clear = () => {
    setName("");
    setMembers([]);
    edit("");
    setFrom("");
    setTo("");
  };
  const current = zones.find((z) => z.name === editing);
  const selected = nets.filter((n) => members.includes(n.id));
  const problem = !/^[A-Za-z0-9][A-Za-z0-9 &'()/._-]{0,39}$/.test(name.trim())
    ? "Enter a zone name of up to 40 characters."
    : !members.length || members.length > 128 || selected.length !== members.length
      ? "Select 1–128 existing networks."
      : selected.some((n) => n.role === "HOTSPOT") && selected.some((n) => n.role !== "HOTSPOT")
        ? "Keep guests separate from private networks."
        : zones.some(
              (z) =>
                z !== current &&
                (z.name.toLowerCase() === name.trim().toLowerCase() || z.members.some((m) => members.includes(m))),
            )
          ? "Each network and name can belong to one zone."
          : editing && !current
            ? "Reload the zone."
            : !editing && zones.length >= 64
              ? "The zone limit has been reached."
              : "";
  const result = zonePreview(d, from, to, protocol, port, action);
  return (
    <Panel
      title="Security zones"
      note="Group interfaces and VLANs, then preview a policy for each path. Zone edits leave existing policies unchanged."
    >
      <div className="cx-pad">
        <details>
          <summary>Manage zones · {zones.length}</summary>
          <div className="form-grid">
            <Pick
              label="Zone"
              value={editing}
              none="New zone"
              options={zones.map((z) => [z.name, z.name + " · " + z.members.join(", ")])}
              onChange={(v) => {
                edit(v);
                setName(v);
                setMembers(zones.find((z) => z.name === v)?.members ?? []);
              }}
            />
            <Text label="Zone name" value={name} onChange={setName} placeholder="Conference rooms" />
            {nets.map((n) => (
              <Tick
                key={n.id}
                checked={members.includes(n.id)}
                label={n.id + " · " + n.name}
                hint={n.portId + " · " + n.subnet}
                onChange={(v) => setMembers(v ? [...members, n.id] : members.filter((id) => id !== n.id))}
              />
            ))}
          </div>
          {problem && <p className="cx-hint">{problem}</p>}
          <button
            type="button"
            className="btn btn-primary"
            disabled={locked || !!problem}
            onClick={() => {
              update((x) => {
                const list = (x.securityZones ??= []),
                  item = { name: name.trim(), members };
                x.securityZones = editing ? list.map((z) => (z.name === editing ? item : z)) : [...list, item];
              });
              clear();
              notify("Zone added to edits. Save the draft to keep it on the gateway.");
            }}
          >
            Stage zone
          </button>
          {current && (
            <button
              type="button"
              className="btn"
              disabled={locked}
              onClick={() => {
                update((x) => {
                  x.securityZones = zones.filter((z) => z.name !== editing);
                  if (!x.securityZones.length) delete x.securityZones;
                });
                clear();
                notify("Zone removed from draft. Existing rules remain.");
              }}
            >
              Remove zone
            </button>
          )}
        </details>
        <details>
          <summary>Build policies from interfaces or zones</summary>
          <div className="form-grid">
            <Pick label="Source" options={choices} value={from} none="Select source" onChange={setFrom} />
            <Pick
              label="Destination"
              options={wan ? [...choices, [wan.portId, "Internet · every WAN"]] : choices}
              value={to}
              none="Select destination"
              onChange={setTo}
            />
            <Pick
              label="Service"
              options={[
                ["tcp", "TCP"],
                ["udp", "UDP"],
              ]}
              value={protocol}
              onChange={(v) => service(v === "tcp" ? "tcp" : "udp")}
            />
            <Num label="Destination port" value={port} min={1} max={65535} onChange={setPort} />
            <Pick
              label="Decision"
              options={[
                ["drop", "Block"],
                ["accept", "Allow"],
              ]}
              value={action}
              onChange={(v) => setAction(v === "accept" ? "accept" : "drop")}
            />
          </div>
          <p role="status">
            {result.error || result.rules.length + " paths for new connections · appended after current policies"}
          </p>
          {result.warnings.map((w) => (
            <p key={w} className="cx-warn">
              {w}
            </p>
          ))}
          {result.rules.map((r) => (
            <p key={r.name} className="mono">
              {action === "drop" ? "Block" : "Allow"} · {r.from} → {r.to === wan?.portId ? "All WANs" : r.to} ·{" "}
              {protocol.toUpperCase()} {port}
            </p>
          ))}
          <button
            type="button"
            className="btn btn-primary"
            disabled={locked || !!result.error}
            onClick={() => {
              update((x) => {
                x.rules.push(...result.rules);
              });
              notify("Added " + result.rules.length + " draft policies. Review the changes before applying.");
              setFrom("");
              setTo("");
            }}
          >
            Add previewed policies to draft
          </button>
        </details>
        <p role="status">{message}</p>
      </div>
    </Panel>
  );
}
