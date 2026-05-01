"use client";

import { useState, useEffect } from "react";
import AutoRefresh from "./AutoRefresh";

const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://backend:4000";

export default function HomePage() {
  const [token, setToken] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState("overview");
  const [menus, setMenus] = useState<any[]>([]);
  const [announcements, setAnnouncements] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [pages, setPages] = useState<any[]>([]);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [media, setMedia] = useState<any[]>([]);
  const [editingMenu, setEditingMenu] = useState<any>(null);
  const [editingAnnouncement, setEditingAnnouncement] = useState<any>(null);
  const [newAnnouncement, setNewAnnouncement] = useState({
    title: "",
    message: "",
    priority: "NORMAL",
  });

  useEffect(() => {
    const login = async () => {
      try {
        const loginRes = await fetch(`${backendUrl}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "admin", password: "admin123" }),
        });
        if (!loginRes.ok) throw new Error("Login failed");
        const data = await loginRes.json();
        setToken(data.token);
      } catch (error) {
        console.error("Login error:", error);
      }
    };
    login();
  }, []);

  useEffect(() => {
    if (!token) return;
    const loadAllData = async () => {
      try {
        const [
          menusRes,
          announcementsRes,
          servicesRes,
          pagesRes,
          schedulesRes,
          mediaRes,
        ] = await Promise.all([
          fetch(`${backendUrl}/api/menus`),
          fetch(`${backendUrl}/api/announcements`),
          fetch(`${backendUrl}/api/services`),
          fetch(`${backendUrl}/api/pages`),
          fetch(`${backendUrl}/api/schedules`),
          fetch(`${backendUrl}/api/media`),
        ]);
        if (menusRes.ok) setMenus(await menusRes.json());
        if (announcementsRes.ok)
          setAnnouncements(await announcementsRes.json());
        if (servicesRes.ok) setServices(await servicesRes.json());
        if (pagesRes.ok) setPages(await pagesRes.json());
        if (schedulesRes.ok) setSchedules(await schedulesRes.json());
        if (mediaRes.ok) setMedia(await mediaRes.json());
      } catch (error) {
        console.error("Data load error:", error);
      }
    };
    loadAllData();
    const interval = setInterval(loadAllData, 15000);
    return () => clearInterval(interval);
  }, [token]);

  const handleAddAnnouncement = async () => {
    if (!token || !newAnnouncement.title) return;
    try {
      const res = await fetch(`${backendUrl}/api/announcements`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(newAnnouncement),
      });
      if (res.ok) {
        setAnnouncements([
          ...(await res.json().then((a) => [...announcements, a])),
          ...announcements.slice(0, -1),
        ]);
        setNewAnnouncement({ title: "", message: "", priority: "NORMAL" });
      }
    } catch (error) {
      console.error("Error adding announcement:", error);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    if (!token) return;
    try {
      const res = await fetch(`${backendUrl}/api/announcements/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setAnnouncements(announcements.filter((a) => a.id !== id));
      }
    } catch (error) {
      console.error("Error deleting announcement:", error);
    }
  };

  if (!token) {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
          color: "white",
        }}
      >
        <div style={{ textAlign: "center" }}>
          <h1>Loading CMS...</h1>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#f5f5f5",
        fontFamily: "Inter, Arial, sans-serif",
      }}
    >
      <AutoRefresh intervalMs={15000} />

      {/* Header */}
      <div
        style={{
          background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
          color: "white",
          padding: "30px 40px",
          boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
        }}
      >
        <h1 style={{ margin: "0 0 8px 0", fontSize: "32px" }}>
          🏨 Hospitality TV CMS
        </h1>
        <p style={{ margin: "0", opacity: 0.9 }}>
          Enterprise management dashboard
        </p>
      </div>

      {/* Navigation Tabs */}
      <div
        style={{
          display: "flex",
          gap: "0",
          background: "white",
          borderBottom: "2px solid #e0e0e0",
          padding: "0 40px",
          overflowX: "auto",
        }}
      >
        {[
          { id: "overview", label: "📊 Overview" },
          { id: "landing", label: "🎨 Landing Page" },
          { id: "menus", label: "🍽️ Menus" },
          { id: "announcements", label: "📢 Announcements" },
          { id: "services", label: "🏨 Services" },
          { id: "pages", label: "📄 Custom Pages" },
          { id: "schedules", label: "⏰ Schedules" },
          { id: "media", label: "🖼️ Media Gallery" },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            style={{
              background: activeTab === tab.id ? "#667eea" : "transparent",
              color: activeTab === tab.id ? "white" : "#333",
              border: "none",
              padding: "16px 20px",
              fontSize: "14px",
              fontWeight: "500",
              cursor: "pointer",
              transition: "all 0.3s",
              whiteSpace: "nowrap",
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div style={{ padding: "40px", maxWidth: "1400px", margin: "0 auto" }}>
        {/* Announcements Tab */}
        {activeTab === "announcements" && (
          <div>
            <h2 style={{ marginTop: 0 }}>📢 Announcements Management</h2>

            <div
              style={{
                background: "white",
                padding: "20px",
                borderRadius: "12px",
                marginBottom: "30px",
              }}
            >
              <h3>Add New Announcement</h3>
              <div style={{ display: "grid", gap: "15px" }}>
                <input
                  type="text"
                  placeholder="Title"
                  value={newAnnouncement.title}
                  onChange={(e) =>
                    setNewAnnouncement({
                      ...newAnnouncement,
                      title: e.target.value,
                    })
                  }
                  style={{
                    padding: "10px",
                    border: "1px solid #ddd",
                    borderRadius: "6px",
                    fontFamily: "Inter, Arial",
                  }}
                />
                <textarea
                  placeholder="Message"
                  value={newAnnouncement.message}
                  onChange={(e) =>
                    setNewAnnouncement({
                      ...newAnnouncement,
                      message: e.target.value,
                    })
                  }
                  style={{
                    padding: "10px",
                    border: "1px solid #ddd",
                    borderRadius: "6px",
                    minHeight: "80px",
                    fontFamily: "Inter, Arial",
                  }}
                />
                <select
                  value={newAnnouncement.priority}
                  onChange={(e) =>
                    setNewAnnouncement({
                      ...newAnnouncement,
                      priority: e.target.value,
                    })
                  }
                  style={{
                    padding: "10px",
                    border: "1px solid #ddd",
                    borderRadius: "6px",
                    fontFamily: "Inter, Arial",
                  }}
                >
                  <option value="LOW">Low Priority</option>
                  <option value="NORMAL">Normal Priority</option>
                  <option value="HIGH">High Priority</option>
                  <option value="URGENT">Urgent</option>
                </select>
                <button
                  onClick={handleAddAnnouncement}
                  style={{
                    padding: "12px 24px",
                    background: "#667eea",
                    color: "white",
                    border: "none",
                    borderRadius: "6px",
                    cursor: "pointer",
                    fontSize: "14px",
                    fontWeight: "600",
                  }}
                >
                  Add Announcement
                </button>
              </div>
            </div>

            <div style={{ display: "grid", gap: "15px" }}>
              {announcements.map((ann) => (
                <div
                  key={ann.id}
                  style={{
                    background: ann.backgroundColor || "#FF6B6B",
                    color: ann.textColor || "#FFFFFF",
                    padding: "20px",
                    borderRadius: "12px",
                    boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                  }}
                >
                  <h4 style={{ margin: "0 0 8px 0" }}>{ann.title}</h4>
                  <p style={{ margin: "0 0 12px 0" }}>{ann.message}</p>
                  <div
                    style={{
                      display: "flex",
                      gap: "10px",
                      justifyContent: "space-between",
                    }}
                  >
                    <span style={{ fontSize: "12px", opacity: 0.8 }}>
                      Priority: {ann.priority}
                    </span>
                    <button
                      onClick={() => handleDeleteAnnouncement(ann.id)}
                      style={{
                        padding: "6px 12px",
                        background: "rgba(255,255,255,0.2)",
                        color: "white",
                        border: "none",
                        borderRadius: "4px",
                        cursor: "pointer",
                        fontSize: "12px",
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Menus Tab */}
        {activeTab === "menus" && (
          <div>
            <h2 style={{ marginTop: 0 }}>🍽️ Hotel Menus</h2>
            <p>
              Manage restaurant menus and dining options for guest TV displays
            </p>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))",
                gap: "20px",
                marginTop: "20px",
              }}
            >
              {menus.length === 0 ? (
                <p style={{ color: "#999" }}>
                  No menus created yet. Add your first menu!
                </p>
              ) : (
                menus.map((menu) => (
                  <div
                    key={menu.id}
                    style={{
                      background: "white",
                      padding: "20px",
                      borderRadius: "12px",
                      boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                    }}
                  >
                    <h4 style={{ margin: "0 0 8px 0" }}>{menu.name}</h4>
                    <p
                      style={{
                        margin: "0 0 12px 0",
                        color: "#666",
                        fontSize: "14px",
                      }}
                    >
                      {menu.category} • {menu.items?.length || 0} items
                    </p>
                    {menu.description && (
                      <p style={{ margin: "0 0 12px 0", fontSize: "13px" }}>
                        {menu.description}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Services Tab */}
        {activeTab === "services" && (
          <div>
            <h2 style={{ marginTop: 0 }}>🏨 Hotel Services</h2>
            <p>Manage room services, concierge, and amenity information</p>
            <div style={{ display: "grid", gap: "15px", marginTop: "20px" }}>
              {services.length === 0 ? (
                <p style={{ color: "#999" }}>No services added yet</p>
              ) : (
                services.map((service) => (
                  <div
                    key={service.id}
                    style={{
                      background: "white",
                      padding: "20px",
                      borderRadius: "12px",
                      boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                    }}
                  >
                    <h4 style={{ margin: "0 0 8px 0" }}>{service.name}</h4>
                    <p
                      style={{
                        margin: "0 0 8px 0",
                        color: "#666",
                        fontSize: "14px",
                      }}
                    >
                      {service.category}
                    </p>
                    {service.phoneNumber && (
                      <p style={{ margin: "0 0 8px 0", fontSize: "13px" }}>
                        📞 {service.phoneNumber}
                      </p>
                    )}
                    {service.email && (
                      <p style={{ margin: "0 0 8px 0", fontSize: "13px" }}>
                        📧 {service.email}
                      </p>
                    )}
                    {service.hours && (
                      <p style={{ margin: "0 0 0 0", fontSize: "13px" }}>
                        🕐 {service.hours}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Pages Tab */}
        {activeTab === "pages" && (
          <div>
            <h2 style={{ marginTop: 0 }}>📄 Custom Pages</h2>
            <p>Create custom branded pages for TV displays</p>
            <div style={{ display: "grid", gap: "15px", marginTop: "20px" }}>
              {pages.length === 0 ? (
                <p style={{ color: "#999" }}>No custom pages created yet</p>
              ) : (
                pages.map((page) => (
                  <div
                    key={page.id}
                    style={{
                      background: page.backgroundColor || "white",
                      color: page.textColor || "black",
                      padding: "20px",
                      borderRadius: "12px",
                      boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                    }}
                  >
                    <h4 style={{ margin: "0 0 8px 0" }}>{page.title}</h4>
                    <p style={{ margin: "0 0 8px 0", fontSize: "13px" }}>
                      /{page.slug}
                    </p>
                    <p
                      style={{
                        margin: "0 0 0 0",
                        fontSize: "13px",
                        opacity: 0.8,
                      }}
                    >
                      {page.content.substring(0, 100)}...
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Schedules Tab */}
        {activeTab === "schedules" && (
          <div>
            <h2 style={{ marginTop: 0 }}>⏰ Hotel Events & Schedules</h2>
            <p>Manage events, maintenance windows, and service hours</p>
            <div style={{ display: "grid", gap: "15px", marginTop: "20px" }}>
              {schedules.length === 0 ? (
                <p style={{ color: "#999" }}>No schedules created yet</p>
              ) : (
                schedules.map((schedule) => (
                  <div
                    key={schedule.id}
                    style={{
                      background: "white",
                      padding: "20px",
                      borderRadius: "12px",
                      boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                    }}
                  >
                    <h4 style={{ margin: "0 0 8px 0" }}>{schedule.title}</h4>
                    <p
                      style={{
                        margin: "0 0 8px 0",
                        color: "#666",
                        fontSize: "14px",
                      }}
                    >
                      {schedule.type} •{" "}
                      {new Date(schedule.startTime).toLocaleString()}
                    </p>
                    {schedule.description && (
                      <p style={{ margin: "0 0 0 0", fontSize: "13px" }}>
                        {schedule.description}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Media Tab */}
        {activeTab === "media" && (
          <div>
            <h2 style={{ marginTop: 0 }}>🖼️ Media Gallery</h2>
            <p>Manage images, videos, and promotional content</p>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))",
                gap: "20px",
                marginTop: "20px",
              }}
            >
              {media.length === 0 ? (
                <p style={{ color: "#999" }}>No media uploaded yet</p>
              ) : (
                media.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      background: "white",
                      borderRadius: "12px",
                      overflow: "hidden",
                      boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                    }}
                  >
                    {item.type === "IMAGE" ? (
                      <img
                        src={item.url}
                        alt={item.title}
                        style={{
                          width: "100%",
                          height: "150px",
                          objectFit: "cover",
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: "100%",
                          height: "150px",
                          background: "#f0f0f0",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: "24px",
                        }}
                      >
                        🎬
                      </div>
                    )}
                    <div style={{ padding: "15px" }}>
                      <h4 style={{ margin: "0 0 4px 0", fontSize: "14px" }}>
                        {item.title}
                      </h4>
                      <p
                        style={{ margin: "0", fontSize: "12px", color: "#999" }}
                      >
                        {item.category} • {item.type}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
