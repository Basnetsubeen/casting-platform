"use client";

import Link from "next/link";
import { useState } from "react";
import CustomPagesEditor from "../CustomPagesEditor";
import LandingEditor from "../LandingEditor";
import MenuEditor from "../MenuEditor";
import { appVersion, propertyName } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { useCmsData } from "../hooks/useCmsData";

const teal = "var(--accent)";

type AdminSection =
  | "menus"
  | "services"
  | "pages"
  | "schedules"
  | "media"
  | "landing"
  | "announcements";

const sidebarItems: { id: AdminSection; label: string }[] = [
  { id: "menus", label: "Menus & dining" },
  { id: "services", label: "Hotel services" },
  { id: "pages", label: "Custom pages" },
  { id: "schedules", label: "Schedules & events" },
  { id: "media", label: "Media gallery" },
  { id: "landing", label: "Landing & TV shell" },
  { id: "announcements", label: "Announcements" },
];

export default function AdminApp() {
  const { token, backendUrl } = useCmsAuth();
  const data = useCmsData(token);
  const [section, setSection] = useState<AdminSection>("menus");

  const now = new Date().toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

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
            Admin
          </span>
          <span style={{ fontSize: "13px", opacity: 0.85 }}>Content &amp; menus</span>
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

      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <aside
          style={{
            width: "260px",
            flexShrink: 0,
            background: "var(--canvas)",
            borderRight: "1px solid var(--line)",
            padding: "16px 0",
          }}
        >
          {sidebarItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                padding: "10px 18px",
                border: "none",
                background: section === item.id ? "var(--canvas)" : "transparent",
                color: "var(--ink)",
                fontSize: "13px",
                cursor: "pointer",
                fontWeight: section === item.id ? 600 : 500,
                borderLeft:
                  section === item.id ? `4px solid ${teal}` : "4px solid transparent",
              }}
            >
              {item.label}
            </button>
          ))}
          <div style={{ padding: "20px 18px 8px", fontSize: "12px", color: "var(--muted)", lineHeight: 1.5 }}>
            <Link href="/management" style={{ color: "var(--accent)", fontWeight: 600 }}>
              Management
            </Link>
            {" · "}
            <Link href="/config" style={{ color: "var(--accent)", fontWeight: 600 }}>
              Config
            </Link>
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
          {section === "menus" && token && (
            <div>
              <h2 style={{ marginTop: 0 }}>Hotel menus</h2>
              <p style={{ color: "var(--muted)", marginBottom: "16px" }}>
                Structured menus for TV and casting (also available as{" "}
                <code>?view=menus</code> on the guest site).
              </p>
              <MenuEditor
                backendUrl={backendUrl}
                token={token}
                menus={data.menus}
                onMenusUpdated={data.reloadMenus}
              />
            </div>
          )}

          {section === "services" && (
            <div>
              <h2 style={{ marginTop: 0 }}>Hotel services</h2>
              <p style={{ color: "var(--muted)" }}>
                Concierge and amenity listings shown to guests. Editing flows can be extended
                when write APIs are added for services.
              </p>
              <div style={{ display: "grid", gap: "12px", marginTop: "16px" }}>
                {data.services.length === 0 ? (
                  <p style={{ color: "var(--muted)" }}>No services in the database.</p>
                ) : (
                  data.services.map((service) => (
                    <div
                      key={service.id}
                      style={{
                        background: "white",
                        padding: "18px",
                        borderRadius: "8px",
                        boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
                      }}
                    >
                      <h4 style={{ margin: "0 0 8px 0" }}>{service.name}</h4>
                      <p style={{ margin: "0 0 8px 0", color: "var(--muted)", fontSize: "14px" }}>
                        {service.category}
                      </p>
                      {service.phoneNumber && (
                        <p style={{ margin: "0 0 4px 0", fontSize: "13px" }}>Phone: {service.phoneNumber}</p>
                      )}
                      {service.email && (
                        <p style={{ margin: "0 0 4px 0", fontSize: "13px" }}>Email: {service.email}</p>
                      )}
                      {service.hours && (
                        <p style={{ margin: 0, fontSize: "13px" }}>Hours: {service.hours}</p>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {section === "pages" && token && (
            <div>
              <h2 style={{ marginTop: 0 }}>Custom pages</h2>
              <CustomPagesEditor
                backendUrl={backendUrl}
                token={token}
                pages={data.pages}
                onRefresh={data.loadAllData}
              />
            </div>
          )}

          {section === "schedules" && (
            <div>
              <h2 style={{ marginTop: 0 }}>Schedules &amp; events</h2>
              <div style={{ display: "grid", gap: "12px", marginTop: "12px" }}>
                {data.schedules.length === 0 ? (
                  <p style={{ color: "var(--muted)" }}>No schedules.</p>
                ) : (
                  data.schedules.map((schedule) => (
                    <div
                      key={schedule.id}
                      style={{
                        background: "white",
                        padding: "18px",
                        borderRadius: "8px",
                        border: "1px solid var(--line)",
                      }}
                    >
                      <h4 style={{ margin: "0 0 8px 0" }}>{schedule.title}</h4>
                      <p style={{ margin: "0 0 8px 0", color: "var(--muted)", fontSize: "14px" }}>
                        {schedule.type} · {new Date(schedule.startTime).toLocaleString()}
                      </p>
                      {schedule.description && (
                        <p style={{ margin: 0, fontSize: "13px" }}>{schedule.description}</p>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {section === "media" && (
            <div>
              <h2 style={{ marginTop: 0 }}>Media gallery</h2>
              <p style={{ color: "var(--muted)", marginBottom: "16px" }}>
                Promotional images and clips referenced by the TV experience.
              </p>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
                  gap: "16px",
                }}
              >
                {data.media.length === 0 ? (
                  <p style={{ color: "var(--muted)" }}>No media.</p>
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
                          style={{ width: "100%", height: "150px", objectFit: "cover" }}
                        />
                      ) : (
                        <div
                          style={{
                            height: "150px",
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
                      <div style={{ padding: "14px" }}>
                        <div style={{ fontWeight: 600 }}>{item.title}</div>
                        <div style={{ fontSize: "12px", color: "var(--muted)", marginTop: "4px" }}>
                          {item.category} · {item.type}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {section === "landing" && token && (
            <div>
              <h2 style={{ marginTop: 0 }}>Landing &amp; TV shell</h2>
              <LandingEditor backendUrl={backendUrl} token={token} />
            </div>
          )}

          {section === "announcements" && token && (
            <div>
              <h2 style={{ marginTop: 0 }}>Announcements</h2>
              <div
                style={{
                  background: "white",
                  padding: "20px",
                  borderRadius: "8px",
                  marginBottom: "20px",
                  boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
                }}
              >
                <h3 style={{ marginTop: 0 }}>New announcement</h3>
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
                    style={{
                      padding: "10px",
                      border: "1px solid var(--line)",
                      borderRadius: "6px",
                      minHeight: "80px",
                    }}
                  />
                  <select
                    value={data.newAnnouncement.priority}
                    onChange={(e) =>
                      data.setNewAnnouncement({
                        ...data.newAnnouncement,
                        priority: e.target.value,
                      })
                    }
                    style={{ padding: "10px", border: "1px solid var(--line)", borderRadius: "6px" }}
                  >
                    <option value="LOW">Low</option>
                    <option value="NORMAL">Normal</option>
                    <option value="HIGH">High</option>
                    <option value="URGENT">Urgent</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => data.handleAddAnnouncement()}
                    style={{
                      padding: "12px 20px",
                      background: teal,
                      color: "white",
                      border: "none",
                      borderRadius: "6px",
                      cursor: "pointer",
                      fontWeight: 600,
                    }}
                  >
                    Create
                  </button>
                </div>
              </div>
              <div style={{ display: "grid", gap: "12px" }}>
                {data.announcements.map((ann) => (
                  <div
                    key={ann.id}
                    style={{
                      background: ann.backgroundColor || teal,
                      color: ann.textColor || "var(--surface)",
                      padding: "18px",
                      borderRadius: "8px",
                    }}
                  >
                    <strong>{ann.title}</strong>
                    <p style={{ margin: "10px 0 0", opacity: 0.95 }}>{ann.message}</p>
                    <div style={{ marginTop: "10px", fontSize: "12px", opacity: 0.85 }}>
                      {ann.priority}
                    </div>
                    <button
                      type="button"
                      onClick={() => data.handleDeleteAnnouncement(ann.id)}
                      style={{
                        marginTop: "12px",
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
        </main>
      </div>
    </div>
  );
}
