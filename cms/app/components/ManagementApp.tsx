"use client";

import Link from "next/link";
import {ArrowUpRight,Cast,Radio,MonitorPlay} from "lucide-react";
import { useEffect, useState } from "react";
import CastingInsights from "./CastingInsights";
import LandingEditor from "../LandingEditor";
import RoomTablets from "./RoomTablets";
import WakeUpCallsPanel from "./guest/WakeUpCallsPanel";
import RequestOptionsPanel from "./guest/RequestOptionsPanel";
import SurveyPanel from "./guest/SurveyPanel";
import RoomGuestEditor from "../RoomGuestEditor";
import Connectivity from "./wifi/Connectivity";
import CodesPanel from "./wifi/CodesPanel";
import OnlinePanel from "./wifi/OnlinePanel";
import UsagePanel from "./wifi/UsagePanel";
import PmsPanel from "./pms/PmsPanel";
import BackupStatusPanel from "./BackupStatusPanel";
import IptvPanel from "./iptv/IptvPanel";
import ServiceMonitor from "./ServiceMonitor";
import ServiceCatalog from "./ServiceCatalog";
import AlertEmail from "./AlertEmail";
import ProtectionPanel from "./ProtectionPanel";
import ManagementOverview from "./ManagementOverview";

import ConsoleShell, { type NavGroup } from "./ConsoleShell";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { useCmsData } from "../hooks/useCmsData";
import { useSystemInfo } from "../hooks/useSystemInfo";
import { useCastSessions } from "../hooks/useCastSessions";

const NAV: NavGroup[] = [
  {
    label: "System",
    items: [
      { id: "system-status", label: "System status", icon: "server", perm: "system.view" },
      { id: "monitor", label: "Service monitor", icon: "bell", perm: "system.view" },
      { id: "service-containers", label: "Service containers", icon: "server", perm: "system.view" },
      { id: "cast-controller", label: "Cast controller", icon: "cast", perm: "system.view" },
      { id: "backend-detail", label: "Backend server", icon: "server", perm: "system.view" },
      { id: "network-iptv", label: "Network and IPTV", icon: "network", perm: "system.view" },
      { id: "pms-integration", label: "PMS and integrations", icon: "plug", perm: "system.view" },
      { id: "maintenance", label: "Maintenance", icon: "wrench", perm: "system.view" },
    ],
  },
  {
    label: "Content and media",
    items: [
      { id: "announcements", label: "Announcements", icon: "bell", perm: "content.manage" },
      { id: "media", label: "Media gallery", icon: "image", perm: "content.manage" },
      { id: "landing", label: "Casting page", icon: "home", perm: "content.manage" },
      { id: "iptv", label: "IPTV and radio", icon: "radio", perm: "content.manage" },
      { id: "guest-requests", label: "Guest requests", icon: "list", perm: "content.manage" },
      { id: "guest-survey", label: "Guest survey", icon: "content", perm: "content.manage" },
    ],
  },
  {
    label: "Hotel",
    items: [
      { id: "room-tablets", label: "Room devices", icon: "devices", perm: "guests.manage" },
      { id: "wake-up-calls", label: "Wake-up calls", icon: "bell", perm: "guests.manage" },
      { id: "guest-list", label: "Guests and rooms", icon: "users", perm: "guests.manage" },
      { id: "schedules", label: "Events and schedules", icon: "calendar", perm: "content.manage" },
      { id: "directory", label: "Services directory", icon: "list", perm: "content.manage" },
      { id: "connectivity", label: "Internet", icon: "globe", perm: "system.view" },
    ],
  },
  {
    label: "Guest Wi-Fi",
    items: [
      { id: "wifi-activity", label: "Connection activity", icon: "operations", perm: ["guests.manage", "network.manage"] },
      { id: "wifi-codes", label: "Access codes", icon: "shield", perm: "guests.manage" },
      { id: "wifi-online", label: "Online devices", icon: "discover", perm: ["guests.manage", "network.manage"] },
      { id: "wifi-usage", label: "Usage", icon: "operations", perm: ["guests.manage", "network.manage"] },
    ],
  },
];

const teal = "var(--accent)";

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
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
      <div className="op-hero"><span className="op-kicker"><Cast size={17}/>Guest entertainment</span><h1>Cast controller</h1>
        <p>{error?"Status unavailable":sessions.length+" active sessions"}</p>
        <Link className="btn" href="/devices?section=casting">Inspect receivers <ArrowUpRight size={16}/></Link>
      </div>
      <CastingInsights token={token}/>
      <p style={{ color: "var(--muted)" }}>
        Active casting sessions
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
                  <td style={{ padding: "10px", fontFamily: "monospace", fontSize: "12px" }}>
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

export default function ManagementApp() {
  const { token, backendUrl, can } = useCmsAuth();
  const [secondary, setSecondary] = useState<string>("system-status");
  const usesContent = ["directory", "media", "schedules", "announcements"].includes(secondary);
  const data = useCmsData(can("content.manage") && usesContent ? token : null);
  useEffect(()=>{const next=new URLSearchParams(location.search).get("section");
    if(next&&NAV.some(group=>group.items.some(item=>item.id===next)))setSecondary(next);
  },[]);

  return (
    <ConsoleShell workspace="operations" nav={NAV} current={secondary} onSelect={setSecondary}>

          {secondary === "wifi-activity" && <Connectivity visit={setSecondary} />}
          {secondary === "wifi-codes" && <CodesPanel />}
          {secondary === "wifi-online" && <OnlinePanel />}
          {secondary === "wifi-usage" && <UsagePanel />}
          {secondary === "monitor" && token && <ServiceMonitor token={token} visit={setSecondary} />}
          {secondary === "service-containers" && <ServiceCatalog />}
          {secondary === "monitor" && token && can("network.manage") && <ProtectionPanel token={token} />}
          {secondary === "monitor" && token && can("config.manage") && <AlertEmail token={token} />}
          {secondary === "system-status" && token && (
            <ManagementOverview token={token} go={setSecondary} />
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
                Assign physical ports and configure WAN, PMS, guest and IPTV networks, static routes and firewall rules under <strong>Configuration → Gateway &amp; ports</strong>.
              </p>
              {can("content.manage") && <button className="btn" onClick={()=>setSecondary("iptv")}><Radio size={18}/>Manage TV & radio channels</button>}{" "}
              {can("network.manage") && <Link
                href="/config"
                className="btn btn-primary"
                style={{ marginTop: "16px", textDecoration: "none" }}
                >
                Open gateway &amp; ports
              </Link>}
            </div>
          )}
          {secondary === "pms-integration" && <PmsPanel />}
          {secondary === "maintenance" && token && can("system.view") && (
            <BackupStatusPanel token={token} />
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
                  {data.announcementError && (
                    <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{data.announcementError}</p>
                  )}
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
              <div className="op-hero"><span className="op-kicker"><Cast size={17}/>Guest display</span><h1>Casting page</h1><p>Customise the welcome message, hotel artwork and pairing instructions.</p></div>
              <LandingEditor backendUrl={backendUrl} token={token} />
            </div>
          )}

          {secondary === "iptv" && can("content.manage") && <section className="op-iptv">
            <div className="op-hero"><span className="op-kicker"><Radio size={16}/>Headend inputs</span>
              <h1>Live TV & radio</h1>
              <p>Use a UDP or RTP multicast output from the headend. Add one TV or radio service below, or import an M3U lineup.</p>
              <div className="op-actions">
                <button className="btn" onClick={()=>{const field=document.querySelector<HTMLInputElement>('.op-iptv input[type=number]');field?.scrollIntoView({block:"center"});field?.focus({preventScroll:true})}}>Channel editor</button>
                <Link className="btn" href="/admin?section=tv-home"><MonitorPlay size={16}/>TV classes</Link>
                <button className="btn" onClick={()=>setSecondary("landing")}><Cast size={16}/>Casting page</button>
              </div>
            </div><IptvPanel/></section>}
          {secondary === "connectivity" && <div className="op-links">
            {can("guests.manage") && <button onClick={()=>setSecondary("wifi-codes")}>Guest access codes</button>}
            {(can("guests.manage")||can("network.manage")) && <button onClick={()=>setSecondary("wifi-online")}>Connected devices</button>}
            <button onClick={()=>setSecondary("network-iptv")}>Network and IPTV</button>
          </div>}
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
          {secondary === "room-tablets" && token && <RoomTablets token={token} />}
          {secondary === "guest-requests" && token && <RequestOptionsPanel token={token} />}
          {secondary === "guest-survey" && token && <SurveyPanel token={token} />}
          {secondary === "wake-up-calls" && token && <WakeUpCallsPanel token={token} />}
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
    </ConsoleShell>
  );
}
