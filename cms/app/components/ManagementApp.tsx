"use client";

import Link from "next/link";
import { useMemo, useState, useCallback } from "react";
import LandingEditor from "../LandingEditor";
import RoomGuestEditor from "../RoomGuestEditor";
import { appVersion, propertyName } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { useCmsData } from "../hooks/useCmsData";
import { useSystemInfo } from "../hooks/useSystemInfo";
import { useCastSessions } from "../hooks/useCastSessions";

type PrimaryTab = "system" | "content" | "internet" | "services" | "hotel";

const DEFAULT_SECONDARY: Record<PrimaryTab, string> = {
  system: "system-status",
  content: "announcements",
  internet: "connectivity",
  services: "directory",
  hotel: "guest-list",
};

const teal = "var(--accent)";
const tealDark = "var(--ink)";

function StatusBadge({
  label,
  ok,
}: {
  label: string;
  ok: boolean | null;
}) {
  const text =
    ok === null ? "…" : ok ? "ONLINE" : "OFFLINE";
  const color =
    ok === null ? "var(--muted)" : ok ? "var(--success)" : "var(--danger)";
  return (
    <div style={{ textAlign: "center" }}>
      <div
        style={{
          width: "120px",
          height: "120px",
          borderRadius: "50%",
          background: `${color}22`,
          border: `3px solid ${color}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          margin: "0 auto 10px",
          fontWeight: 700,
          fontSize: "13px",
          color,
        }}
      >
        {text}
      </div>
      <div style={{ fontSize: "13px", color: "var(--muted)", fontWeight: 600 }}>{label}</div>
    </div>
  );
}

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

function ManagementOverview({ token }: { token: string }) {
  const { info, error } = useSystemInfo(token);
  const badgeOk = error ? false : info ? true : null;

  return (
    <div>
      <h2 style={{ marginTop: 0, color: "var(--ink)" }}>System status</h2>
      <p style={{ color: "var(--muted)", maxWidth: 720, lineHeight: 1.6 }}>
        Live operations dashboard for guest internet and in-room TV status — API-backed where available.
      </p>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "28px",
          marginTop: "24px",
          justifyContent: "flex-start",
        }}
      >
        <StatusBadge label="JSON API" ok={badgeOk} />
        <StatusBadge label="Cast stack" ok={badgeOk} />
        <StatusBadge label="PMS interface" ok={false} />
        <StatusBadge label="Internet path" ok={badgeOk} />
      </div>
      {info && (
        <div
          style={{
            marginTop: "28px",
            padding: "18px",
            background: "white",
            borderRadius: "8px",
            maxWidth: "520px",
            boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
            fontSize: "14px",
            color: "var(--ink-soft)",
          }}
        >
          <div>
            <strong>Rooms:</strong> {info.hotelData.roomCount}
          </div>
          <div style={{ marginTop: "6px" }}>
            <strong>Active casts:</strong> {info.hotelData.activeCastSessions}
          </div>
          <div style={{ marginTop: "6px" }}>
            <strong>Checked-in names:</strong> {info.hotelData.roomsWithGuestName}
          </div>
          <div style={{ marginTop: "6px" }}>
            <strong>Memory (heap):</strong> {fmtBytes(info.runtimeMemory.heapUsed)} /{" "}
            {fmtBytes(info.runtimeMemory.heapTotal)}
          </div>
        </div>
      )}
      {error && (
        <p style={{ color: "var(--danger)", marginTop: "16px" }}>
          Could not load live metrics — verify admin token and API.
        </p>
      )}
    </div>
  );
}

function BackendDetailPanel({ token }: { token: string }) {
  const { info, error } = useSystemInfo(token);
  if (error) return <p style={{ color: "var(--danger)" }}>{error}</p>;
  if (!info) return <p style={{ color: "var(--muted)" }}>Loading…</p>;
  return (
    <div style={{ maxWidth: "900px" }}>
      <h2 style={{ marginTop: 0 }}>Backend server detail</h2>
      <table style={{ width: "100%", borderCollapse: "collapse", background: "white", fontSize: "14px" }}>
        <tbody>
          {[
            ["Release", info.release],
            ["Node", info.process.node],
            ["Uptime (s)", String(info.process.uptimeSeconds)],
            ["Hostname", info.host.hostname],
            ["Platform", info.host.platform],
            ["Load avg", info.host.loadAvg.map((x) => x.toFixed(2)).join(" ")],
            ["OS memory free", fmtBytes(info.host.memory.freeBytes)],
            ["OS memory total", fmtBytes(info.host.memory.totalBytes)],
            ["Heap used", fmtBytes(info.runtimeMemory.heapUsed)],
            ["RSS", fmtBytes(info.runtimeMemory.rss)],
            ["Casting proxy URL", info.castingProxyConfiguredUrl],
          ].map(([k, v]) => (
            <tr key={k} style={{ borderBottom: "1px solid var(--line)" }}>
              <td style={{ padding: "10px 12px", fontWeight: 600, width: "200px", background: "var(--canvas)" }}>
                {k}
              </td>
              <td style={{ padding: "10px 12px", fontFamily: k === "Casting proxy URL" ? "monospace" : "inherit", fontSize: "13px" }}>
                {v}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CastControllerPanel({ token }: { token: string }) {
  const { sessions, error } = useCastSessions(token);
  return (
    <div style={{ maxWidth: "960px" }}>
      <h2 style={{ marginTop: 0 }}>Cast controller</h2>
      <p style={{ color: "var(--muted)" }}>
        Every active Chromecast session on the property, live.
      </p>
      {error && <p style={{ color: "var(--danger)" }}>{error}</p>}
      <div style={{ overflowX: "auto", background: "white", borderRadius: "8px", marginTop: "12px" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
          <thead>
            <tr style={{ background: "var(--canvas)", textAlign: "left" }}>
              <th style={{ padding: "10px" }}>Room</th>
              <th style={{ padding: "10px" }}>Chromecast IP</th>
              <th style={{ padding: "10px" }}>Guest device</th>
              <th style={{ padding: "10px" }}>Expires</th>
            </tr>
          </thead>
          <tbody>
            {sessions.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ padding: "16px", color: "var(--muted)" }}>
                  No active sessions.
                </td>
              </tr>
            ) : (
              sessions.map((s) => (
                <tr key={s.guestSessionId} style={{ borderTop: "1px solid var(--line)" }}>
                  <td style={{ padding: "10px" }}>{s.roomNumber}</td>
                  <td style={{ padding: "10px", fontFamily: "monospace" }}>{s.chromecastIp}</td>
                  <td style={{ padding: "10px", fontFamily: "monospace", fontSize: "11px" }}>
                    {s.guestDeviceId}
                  </td>
                  <td style={{ padding: "10px" }}>{new Date(s.expiresAt).toLocaleString()}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Placeholder({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <h2 style={{ marginTop: 0, color: "var(--ink)" }}>{title}</h2>
      <p style={{ color: "var(--muted)", lineHeight: 1.7, maxWidth: 720 }}>{body}</p>
      <div
        style={{
          marginTop: "20px",
          padding: "20px",
          background: "var(--surface)",
          borderRadius: "8px",
          border: "1px dashed var(--line)",
          color: "var(--muted)",
          fontSize: "14px",
        }}
      >
        Feature scaffold — wire your IPTV, VoD, or network appliances here.
      </div>
    </div>
  );
}

export default function ManagementApp() {
  const { token, backendUrl } = useCmsAuth();
  const data = useCmsData(token);
  const [primary, setPrimary] = useState<PrimaryTab>("system");
  const [secondary, setSecondary] = useState<string>("system-status");

  const goPrimary = useCallback((p: PrimaryTab) => {
    setPrimary(p);
    setSecondary(DEFAULT_SECONDARY[p]);
  }, []);

  const sidebar = useMemo(() => {
    switch (primary) {
      case "system":
        return [
          { id: "system-status", label: "System status" },
          { id: "cast-controller", label: "Cast controller" },
          { id: "backend-detail", label: "Backend server detail" },
          { id: "network-iptv", label: "Network & IPTV" },
          { id: "pms-integration", label: "PMS / integrations" },
          { id: "maintenance", label: "Maintenance" },
        ];
      case "content":
        return [
          { id: "announcements", label: "Messages & announcements" },
          { id: "media", label: "Media gallery" },
          { id: "landing", label: "Landing & TV shell" },
          { id: "vod", label: "VoD / playlists (planned)" },
          { id: "iptv", label: "IPTV / radio (planned)" },
        ];
      case "internet":
        return [{ id: "connectivity", label: "Connectivity" }];
      case "services":
        return [{ id: "directory", label: "Services directory" }];
      case "hotel":
        return [
          { id: "guest-list", label: "Guest list & rooms" },
          { id: "schedules", label: "Events & schedules" },
        ];
      default:
        return [];
    }
  }, [primary]);

  const now = new Date().toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const primaryTabs: { id: PrimaryTab; label: string }[] = [
    { id: "system", label: "System" },
    { id: "content", label: "Content & media" },
    { id: "internet", label: "Internet" },
    { id: "services", label: "Services" },
    { id: "hotel", label: "Hotel" },
  ];

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        background: "var(--canvas)",
      }}
    >
      <header
        style={{
          background: "var(--ink)",
          color: "var(--canvas)",
          padding: "12px 20px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "baseline", gap: "16px", flexWrap: "wrap" }}>
          <Link href="/" style={{ color: "rgba(255,255,255,0.7)", fontSize: "13px", textDecoration: "none" }}>
            ← Home
          </Link>
          <span style={{ fontSize: "20px", fontFamily: "var(--font-serif)", fontWeight: 500 }}>
            Management
          </span>
        </div>
        <div
          style={{
            fontSize: "12px",
            opacity: 0.95,
            display: "flex",
            flexWrap: "wrap",
            gap: "14px",
            alignItems: "center",
          }}
        >
          <span>{now}</span>
          <span>v{appVersion}</span>
          <span>{propertyName}</span>
        </div>
      </header>

      <div
        style={{
          display: "flex",
          background: "var(--ink-soft)",
          padding: "0 12px",
          gap: "4px",
          flexWrap: "wrap",
        }}
      >
        {primaryTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => goPrimary(t.id)}
            style={{
              padding: "12px 18px",
              border: "none",
              cursor: "pointer",
              fontWeight: 700,
              fontSize: "13px",
              background: primary === t.id ? "var(--surface)" : "transparent",
              color: primary === t.id ? tealDark : "rgba(255,255,255,0.75)",
              borderRadius: "4px 4px 0 0",
              marginTop: "4px",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <aside
          style={{
            width: "240px",
            flexShrink: 0,
            background: "var(--canvas)",
            borderRight: "1px solid var(--line)",
            padding: "16px 0",
          }}
        >
          {sidebar.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSecondary(item.id)}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                padding: "10px 18px",
                border: "none",
                background: secondary === item.id ? "var(--canvas)" : "transparent",
                color: "var(--ink)",
                fontSize: "13px",
                cursor: "pointer",
                fontWeight: secondary === item.id ? 600 : 500,
                borderLeft:
                  secondary === item.id ? `4px solid ${teal}` : "4px solid transparent",
              }}
            >
              {item.label}
            </button>
          ))}
          <div style={{ padding: "20px 18px 8px", fontSize: "11px", color: "var(--muted)", lineHeight: 1.5 }}>
            <Link href="/admin" style={{ color: teal, fontWeight: 600 }}>
              Admin
            </Link>{" "}
            · menus &amp; guest content ·{" "}
            <Link href="/config" style={{ color: teal, fontWeight: 600 }}>
              Config
            </Link>{" "}
            · network &amp; modules
          </div>
        </aside>

        <main
          style={{
            flex: 1,
            padding: "28px 32px",
            background: "var(--canvas)",
            overflow: "auto",
          }}
        >
          {secondary === "system-status" && token && (
            <ManagementOverview token={token} />
          )}
          {secondary === "cast-controller" && token && (
            <CastControllerPanel token={token} />
          )}
          {secondary === "backend-detail" && token && (
            <BackendDetailPanel token={token} />
          )}
          {secondary === "network-iptv" && (
            <div style={{ maxWidth: "720px" }}>
              <h2 style={{ marginTop: 0 }}>Network &amp; IPTV</h2>
              <p style={{ color: "var(--muted)", lineHeight: 1.7 }}>
                Addressing and DHCP ranges for the management and guest networks are stored and edited
                under <strong>CONFIG → Network</strong>.
              </p>
              <Link
                href="/config"
                style={{
                  display: "inline-block",
                  marginTop: "16px",
                  padding: "10px 18px",
                  background: teal,
                  color: "white",
                  borderRadius: "6px",
                  textDecoration: "none",
                  fontWeight: 600,
                }}
              >
                Open CONFIG → Network
              </Link>
            </div>
          )}
          {secondary === "pms-integration" && (
            <Placeholder
              title="PMS / property management interface"
              body="Connect your PMS for reservations and guest names — your API already supports per-room guest display names via Management → Hotel. Extend webhooks here when you integrate."
            />
          )}
          {secondary === "maintenance" && (
            <Placeholder
              title="Maintenance"
              body="Schedule backups, reboot windows, and upgrade casting middleware from this panel once wired to your orchestration layer."
            />
          )}

          {secondary === "announcements" && token && (
            <div>
              <h2 style={{ marginTop: 0 }}>Messages &amp; announcements</h2>
              <p style={{ color: "var(--muted)", marginBottom: "20px" }}>
                Guest-facing alerts on TVs. Full editing also available under Admin.
              </p>
              <div
                style={{
                  background: "white",
                  padding: "20px",
                  borderRadius: "8px",
                  marginBottom: "20px",
                  boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
                }}
              >
                <h3 style={{ marginTop: 0 }}>Add announcement</h3>
                <div style={{ display: "grid", gap: "12px" }}>
                  <input
                    placeholder="Title"
                    value={data.newAnnouncement.title}
                    onChange={(e) =>
                      data.setNewAnnouncement({
                        ...data.newAnnouncement,
                        title: e.target.value,
                      })
                    }
                    style={{ padding: "10px", border: "1px solid var(--line)", borderRadius: "6px" }}
                  />
                  <textarea
                    placeholder="Message"
                    value={data.newAnnouncement.message}
                    onChange={(e) =>
                      data.setNewAnnouncement({
                        ...data.newAnnouncement,
                        message: e.target.value,
                      })
                    }
                    style={{ padding: "10px", border: "1px solid var(--line)", borderRadius: "6px", minHeight: "80px" }}
                  />
                  <button
                    type="button"
                    onClick={() => data.handleAddAnnouncement()}
                    style={{
                      padding: "10px 18px",
                      background: teal,
                      color: "white",
                      border: "none",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontWeight: 600,
                    }}
                  >
                    Add
                  </button>
                </div>
              </div>
              <div style={{ display: "grid", gap: "12px" }}>
                {data.announcements.map((ann) => (
                  <div
                    key={ann.id}
                    style={{
                      background: ann.backgroundColor || "var(--accent)",
                      color: ann.textColor || "var(--surface)",
                      padding: "16px",
                      borderRadius: "8px",
                    }}
                  >
                    <strong>{ann.title}</strong>
                    <p style={{ margin: "8px 0 0", opacity: 0.95 }}>{ann.message}</p>
                    <button
                      type="button"
                      onClick={() => data.handleDeleteAnnouncement(ann.id)}
                      style={{
                        marginTop: "10px",
                        padding: "6px 12px",
                        background: "rgba(255,255,255,0.2)",
                        border: "none",
                        borderRadius: "4px",
                        color: "inherit",
                        cursor: "pointer",
                      }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {secondary === "media" && (
            <div>
              <h2 style={{ marginTop: 0 }}>Media gallery</h2>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
                  gap: "16px",
                }}
              >
                {data.media.length === 0 ? (
                  <p style={{ color: "var(--muted)" }}>No media yet.</p>
                ) : (
                  data.media.map((item) => (
                    <div
                      key={item.id}
                      style={{
                        background: "white",
                        borderRadius: "8px",
                        overflow: "hidden",
                        boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
                      }}
                    >
                      {item.type === "IMAGE" ? (
                        <img
                          src={item.url}
                          alt={item.title}
                          style={{ width: "100%", height: "130px", objectFit: "cover" }}
                        />
                      ) : (
                        <div
                          style={{
                            height: "130px",
                            background: "var(--canvas)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: "28px",
                          }}
                        >
                          ▶
                        </div>
                      )}
                      <div style={{ padding: "12px" }}>
                        <div style={{ fontWeight: 600, fontSize: "14px" }}>{item.title}</div>
                        <div style={{ fontSize: "12px", color: "var(--muted)" }}>
                          {item.category} · {item.type}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {secondary === "landing" && token && (
            <div>
              <h2 style={{ marginTop: 0 }}>Landing &amp; TV shell</h2>
              <LandingEditor backendUrl={backendUrl} token={token} />
            </div>
          )}

          {secondary === "vod" && (
            <Placeholder
              title="VoD / video playlists"
              body="Video-on-demand catalogues and playlist scheduling can be integrated here. Your API currently focuses on casting and hotel content."
            />
          )}
          {secondary === "iptv" && (
            <Placeholder
              title="IPTV & radio"
              body="Channel line-ups and radio streams — connect your stream registry or middleware when ready."
            />
          )}
          {secondary === "connectivity" && (
            <Placeholder
              title="Internet & guest connectivity"
              body="Show captive portal status, bandwidth notes, or VPN health for your property network."
            />
          )}
          {secondary === "directory" && (
            <div>
              <h2 style={{ marginTop: 0 }}>Hotel services directory</h2>
              <p style={{ color: "var(--muted)" }}>Operational view of concierge and amenities.</p>
              <div style={{ display: "grid", gap: "12px", marginTop: "16px" }}>
                {data.services.length === 0 ? (
                  <p style={{ color: "var(--muted)" }}>No services configured.</p>
                ) : (
                  data.services.map((s) => (
                    <div
                      key={s.id}
                      style={{
                        background: "white",
                        padding: "16px",
                        borderRadius: "8px",
                        boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
                      }}
                    >
                      <strong>{s.name}</strong>
                      <div style={{ fontSize: "13px", color: "var(--muted)", marginTop: "6px" }}>
                        {s.category}
                        {s.phoneNumber && ` · ${s.phoneNumber}`}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
          {secondary === "guest-list" && token && (
            <div>
              <h2 style={{ marginTop: 0 }}>Guest list &amp; rooms</h2>
              <RoomGuestEditor backendUrl={backendUrl} token={token} />
            </div>
          )}
          {secondary === "schedules" && (
            <div>
              <h2 style={{ marginTop: 0 }}>Events &amp; schedules</h2>
              <div style={{ display: "grid", gap: "12px" }}>
                {data.schedules.length === 0 ? (
                  <p style={{ color: "var(--muted)" }}>No schedules.</p>
                ) : (
                  data.schedules.map((sch) => (
                    <div
                      key={sch.id}
                      style={{
                        background: "white",
                        padding: "16px",
                        borderRadius: "8px",
                        border: "1px solid var(--line)",
                      }}
                    >
                      <strong>{sch.title}</strong>
                      <div style={{ fontSize: "13px", color: "var(--muted)" }}>
                        {sch.type} · {new Date(sch.startTime).toLocaleString()}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
