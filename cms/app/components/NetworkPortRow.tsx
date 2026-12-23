"use client";

import { useState } from "react";
import type { PortConfig, PortMode, PortRole } from "../hooks/useNetworkPorts";

const ROLES: PortRole[] = ["WAN", "HOTSPOT", "VLAN_TRUNK", "CORPORATE", "SPARE"];

const MODE_FOR_ROLE: Record<PortRole, PortMode> = {
  WAN: "ACCESS",
  PMS: "ACCESS",
  LAN: "ACCESS",
  IPTV: "ACCESS",
  HOTSPOT: "ACCESS",
  CORPORATE: "ACCESS",
  SPARE: "ACCESS",
  MGMT: "ACCESS",
  VLAN_TRUNK: "TRUNK",
};

function roleTakesVlans(role: PortRole): boolean {
  return role === "HOTSPOT" || role === "CORPORATE" || role === "VLAN_TRUNK";
}

function parseVlanIds(text: string): number[] {
  return text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n));
}

export default function NetworkPortRow({
  port,
  onSave,
  saving,
  error,
}: {
  port: PortConfig;
  onSave: (
    portId: string,
    update: { role: PortRole; mode: PortMode; vlanIds: number[] },
  ) => Promise<boolean>;
  saving: boolean;
  error?: string;
}) {
  const [role, setRole] = useState<PortRole>(port.role);
  const [vlanText, setVlanText] = useState(port.vlanIds.join(", "));

  const handleSave = () => {
    onSave(port.portId, {
      role,
      mode: MODE_FOR_ROLE[role],
      vlanIds: roleTakesVlans(role) ? parseVlanIds(vlanText) : [],
    });
  };

  return (
    <tr style={{ borderTop: "1px solid var(--line)" }}>
      <td style={{ padding: "10px", fontWeight: 600 }}>{port.portId}</td>
      <td style={{ padding: "10px", fontFamily: "monospace" }}>{port.interfaceName}</td>
      <td style={{ padding: "8px" }}>
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as PortRole)}
          style={{ width: "100%", padding: "6px" }}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </td>
      <td style={{ padding: "8px" }}>
        {roleTakesVlans(role) ? (
          <input
            style={{ width: "100%", padding: "6px" }}
            value={vlanText}
            placeholder="e.g. 30, 31"
            onChange={(e) => setVlanText(e.target.value)}
          />
        ) : (
          <span style={{ color: "var(--muted)" }}>—</span>
        )}
      </td>
      <td style={{ padding: "8px" }}>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          style={{
            padding: "6px 14px",
            background: "var(--accent)",
            color: "white",
            border: "none",
            borderRadius: "4px",
            cursor: saving ? "wait" : "pointer",
            fontWeight: 600,
          }}
        >
          {saving ? "Saving…" : "Save"}
        </button>
        {error && (
          <div style={{ color: "var(--danger)", fontSize: "12px", marginTop: "4px" }}>{error}</div>
        )}
      </td>
    </tr>
  );
}
