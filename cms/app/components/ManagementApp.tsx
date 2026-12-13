"use client";

import Link from "next/link";
import {Activity,ArrowUpRight,Cast,Radio,Tablet,Server,MonitorPlay,PanelTop,ConciergeBell,Network,Users} from "lucide-react";
import { useEffect, useState } from "react";
import LandingEditor from "../LandingEditor";
import RoomTablets from "./RoomTablets";
import WakeUpCallsPanel from "./guest/WakeUpCallsPanel";
import RequestOptionsPanel from "./guest/RequestOptionsPanel";
import SurveyPanel from "./guest/SurveyPanel";
import RoomGuestEditor from "../RoomGuestEditor";
import CodesPanel from "./wifi/CodesPanel";
import OnlinePanel from "./wifi/OnlinePanel";
import UsagePanel from "./wifi/UsagePanel";
import PmsPanel from "./pms/PmsPanel";
import BackupStatusPanel from "./BackupStatusPanel";
import IptvPanel from "./iptv/IptvPanel";
import { api } from "../lib/api";
import type { PmsStatus } from "./pms/types";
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
      { id: "landing", label: "Landing page", icon: "home", perm: "content.manage" },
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

function ManagementOverview({ token, go }: { token: string; go: (s:string)=>void }) {
  const { info, error } = useSystemInfo(token);
  const {can}=useCmsAuth();
  const [pms, setPms] = useState<PmsStatus | null>(null);
  useEffect(() => {
    let live=true;
    const check=()=>api<PmsStatus>(token, "/api/pms/status").then(s=>{if(live)setPms(s)}).catch(()=>{if(live)setPms(null)});
    void check();
    const timer=setInterval(check,30000);
    return ()=>{live=false;clearInterval(timer)};
  }, [token]);
  const cards=[
    {id:"backend-detail",title:"Server",icon:Server,value:error?"Unreachable":info?"Online":"Checking",detail:info?"Release "+info.release:"System details"},
    {id:"cast-controller",title:"Casting",icon:Cast,value:info&&!error?String(info.hotelData.activeCastSessions):"—",detail:"Active sessions"},
    {id:"pms-integration",title:"Property system",icon:ConciergeBell,value:pms?.adapter==="manual"?"Manual":pms?.state??"Unknown",detail:"PMS integration"},
    {id:"network-iptv",title:"Network",icon:Network,value:"Ports",detail:"Network & IPTV setup"},
  ];
  return <div>
    <div className="op-hero">
      <span className="op-kicker"><Activity size={16}/>Property operations</span>
      <h1>System status</h1>
      <p>{info&&!error?info.hotelData.roomCount+" rooms · "+info.hotelData.roomsWithGuestName+" with guest names · "+fmtBytes(info.runtimeMemory.heapUsed)+" heap in use":error||"Checking the hotel server…"}</p>
    </div>
    <div className="op-cards">{cards.map(({id,title,icon:Icon,value,detail})=>
      <button key={id} className="op-card" onClick={()=>go(id)}><span><Icon/>{title}<ArrowUpRight/></span>
      <strong>{value}</strong><small>{detail}</small></button>)}</div>
    <h2 className="op-heading">Manage the guest experience</h2>
    <div className="op-links">
      {can("devices.view") && <Link href="/devices"><MonitorPlay/>TVs & receivers</Link>}
      {can("content.manage") && <>
        <button onClick={()=>go("iptv")}><Radio/>IPTV & radio</button>
        <Link href="/admin?section=tv-home"><PanelTop/>TV home</Link>
        <button onClick={()=>go("landing")}><Cast/>Casting page</button>
      </>}
      {can("guests.manage") && <>
        <button onClick={()=>go("room-tablets")}><Tablet/>Room devices</button>
        <button onClick={()=>go("guest-list")}><Users/>Guests & rooms</button>
      </>}
    </div>
    <BackupStatusPanel token={token}/>
  </div>;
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
  const data = useCmsData(token);
  const [secondary, setSecondary] = useState<string>("system-status");
  useEffect(()=>{const next=new URLSearchParams(location.search).get("section");
    if(next&&NAV.some(group=>group.items.some(item=>item.id===next)))setSecondary(next);
  },[]);

  return (
    <ConsoleShell workspace="operations" nav={NAV} current={secondary} onSelect={setSecondary}>

          {secondary === "wifi-codes" && <CodesPanel />}
          {secondary === "wifi-online" && <OnlinePanel />}
          {secondary === "wifi-usage" && <UsagePanel />}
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
                Addressing and DHCP ranges for the management and guest networks are stored and edited
                under <strong>Configuration → Network ports</strong>.
              </p>
              {can("content.manage") && <button className="btn" onClick={()=>setSecondary("iptv")}><Radio size={18}/>Manage TV & radio channels</button>}{" "}
              <Link
                href="/config"
                className="btn btn-primary"
                style={{ marginTop: "16px", textDecoration: "none" }}
                >
                Open network ports
              </Link>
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
              <h2 style={{ marginTop: 0 }}>Landing page</h2>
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
