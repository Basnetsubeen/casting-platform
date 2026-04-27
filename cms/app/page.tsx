"use client";

import { useState, useEffect } from "react";
import AutoRefresh from "./AutoRefresh";

const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL ?? "http://backend:4000";

type Room = {
  id: string;
  roomNumber: string;
  chromecastIp: string;
  pairingCode: string;
  isActive: boolean;
};

type Session = {
  guestSessionId: string;
  guestDeviceId: string;
  roomNumber: string;
  chromecastIp: string;
  expiresAt: string;
};

type LandingPageData = {
  id: string;
  hotelName: string;
  subtitle: string;
  welcomeTitle: string;
  welcomeMessage?: string;
  guestName?: string;
  logoUrl?: string;
  backgroundImageUrl?: string;
  primaryColor: string;
  secondaryColor: string;
  tertiaryColor: string;
  quaternaryColor: string;
  showTemperature: boolean;
  showDateTime: boolean;
  instructions: Array<{
    id: string;
    stepNumber: number;
    title: string;
    description: string;
  }>;
};

export default function HomePage() {
  const [token, setToken] = useState<string | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [landingPage, setLandingPage] = useState<LandingPageData | null>(null);
  const [activeTab, setActiveTab] = useState("overview");
  const [editingLandingPage, setEditingLandingPage] = useState(false);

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

    const loadData = async () => {
      try {
        const [roomsRes, sessionsRes, lpRes] = await Promise.all([
          fetch(`${backendUrl}/api/rooms`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
          fetch(`${backendUrl}/api/ops/active-sessions`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
          fetch(`${backendUrl}/api/landing-page`),
        ]);

        if (roomsRes.ok) setRooms(await roomsRes.json());
        if (sessionsRes.ok) setSessions(await sessionsRes.json());
        if (lpRes.ok) setLandingPage(await lpRes.json());
      } catch (error) {
        console.error("Data load error:", error);
      }
    };

    loadData();
    const interval = setInterval(loadData, 15000);
    return () => clearInterval(interval);
  }, [token]);

  const handleUpdateLandingPage = async (
    e: React.FormEvent<HTMLFormElement>,
  ) => {
    e.preventDefault();
    if (!token || !landingPage) return;

    const formData = new FormData(e.currentTarget);
    const updateData = {
      hotelName: formData.get("hotelName"),
      subtitle: formData.get("subtitle"),
      welcomeTitle: formData.get("welcomeTitle"),
      welcomeMessage: formData.get("welcomeMessage"),
      guestName: formData.get("guestName"),
      primaryColor: formData.get("primaryColor"),
      secondaryColor: formData.get("secondaryColor"),
      tertiaryColor: formData.get("tertiaryColor"),
      quaternaryColor: formData.get("quaternaryColor"),
    };

    try {
      const res = await fetch(`${backendUrl}/api/landing-page`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(updateData),
      });

      if (res.ok) {
        const updated = await res.json();
        setLandingPage(updated);
        setEditingLandingPage(false);
        alert("Landing page updated successfully!");
      }
    } catch (error) {
      console.error("Update error:", error);
      alert("Failed to update landing page");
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
          fontFamily: "Inter, Arial, sans-serif",
          background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
          color: "white",
        }}
      >
        <div style={{ textAlign: "center" }}>
          <h1>Loading...</h1>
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
        }}
      >
        {[
          { id: "overview", label: "📊 Overview" },
          { id: "landing", label: "🎨 Landing Page" },
          { id: "rooms", label: "🛏️ Rooms" },
          { id: "sessions", label: "📱 Active Sessions" },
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
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div style={{ padding: "40px", maxWidth: "1400px", margin: "0 auto" }}>
        {/* Overview Tab */}
        {activeTab === "overview" && (
          <div>
            <h2 style={{ marginTop: 0 }}>Dashboard Overview</h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: "20px",
                marginBottom: "40px",
              }}
            >
              <div
                style={{
                  background: "white",
                  padding: "20px",
                  borderRadius: "12px",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                }}
              >
                <div
                  style={{
                    fontSize: "24px",
                    fontWeight: "bold",
                    color: "#667eea",
                  }}
                >
                  {rooms.length}
                </div>
                <div style={{ color: "#666", marginTop: "4px" }}>
                  Total Rooms
                </div>
              </div>
              <div
                style={{
                  background: "white",
                  padding: "20px",
                  borderRadius: "12px",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                }}
              >
                <div
                  style={{
                    fontSize: "24px",
                    fontWeight: "bold",
                    color: "#00c853",
                  }}
                >
                  {sessions.length}
                </div>
                <div style={{ color: "#666", marginTop: "4px" }}>
                  Active Sessions
                </div>
              </div>
              <div
                style={{
                  background: "white",
                  padding: "20px",
                  borderRadius: "12px",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                }}
              >
                <div
                  style={{
                    fontSize: "24px",
                    fontWeight: "bold",
                    color: "#ff6f00",
                  }}
                >
                  {rooms.filter((r) => r.isActive).length}
                </div>
                <div style={{ color: "#666", marginTop: "4px" }}>
                  Active Rooms
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Landing Page Tab */}
        {activeTab === "landing" && landingPage && (
          <div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "20px",
              }}
            >
              <h2 style={{ margin: 0 }}>Landing Page Settings</h2>
              <button
                onClick={() => setEditingLandingPage(!editingLandingPage)}
                style={{
                  background: editingLandingPage ? "#ff6f00" : "#667eea",
                  color: "white",
                  border: "none",
                  padding: "10px 20px",
                  borderRadius: "6px",
                  cursor: "pointer",
                  fontWeight: "500",
                }}
              >
                {editingLandingPage ? "Cancel" : "Edit"}
              </button>
            </div>

            {editingLandingPage ? (
              <form
                onSubmit={handleUpdateLandingPage}
                style={{
                  background: "white",
                  padding: "30px",
                  borderRadius: "12px",
                  display: "grid",
                  gridTemplateColumns: "repeat(2, 1fr)",
                  gap: "20px",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                }}
              >
                <div style={{ gridColumn: "1 / -1" }}>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Hotel Name
                  </label>
                  <input
                    type="text"
                    name="hotelName"
                    defaultValue={landingPage.hotelName}
                    style={{
                      width: "100%",
                      padding: "10px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      fontSize: "14px",
                      boxSizing: "border-box",
                    }}
                  />
                </div>

                <div style={{ gridColumn: "1 / -1" }}>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Subtitle
                  </label>
                  <input
                    type="text"
                    name="subtitle"
                    defaultValue={landingPage.subtitle}
                    style={{
                      width: "100%",
                      padding: "10px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      fontSize: "14px",
                      boxSizing: "border-box",
                    }}
                  />
                </div>

                <div>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Welcome Title
                  </label>
                  <input
                    type="text"
                    name="welcomeTitle"
                    defaultValue={landingPage.welcomeTitle}
                    style={{
                      width: "100%",
                      padding: "10px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      fontSize: "14px",
                      boxSizing: "border-box",
                    }}
                  />
                </div>

                <div>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Guest Name
                  </label>
                  <input
                    type="text"
                    name="guestName"
                    defaultValue={landingPage.guestName || ""}
                    style={{
                      width: "100%",
                      padding: "10px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      fontSize: "14px",
                      boxSizing: "border-box",
                    }}
                  />
                </div>

                <div style={{ gridColumn: "1 / -1" }}>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Welcome Message
                  </label>
                  <textarea
                    name="welcomeMessage"
                    defaultValue={landingPage.welcomeMessage || ""}
                    style={{
                      width: "100%",
                      padding: "10px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      fontSize: "14px",
                      boxSizing: "border-box",
                      minHeight: "80px",
                    }}
                  />
                </div>

                <div>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Primary Color
                  </label>
                  <input
                    type="color"
                    name="primaryColor"
                    defaultValue={landingPage.primaryColor}
                    style={{
                      width: "100%",
                      height: "40px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      cursor: "pointer",
                    }}
                  />
                </div>

                <div>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Secondary Color
                  </label>
                  <input
                    type="color"
                    name="secondaryColor"
                    defaultValue={landingPage.secondaryColor}
                    style={{
                      width: "100%",
                      height: "40px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      cursor: "pointer",
                    }}
                  />
                </div>

                <div>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Tertiary Color
                  </label>
                  <input
                    type="color"
                    name="tertiaryColor"
                    defaultValue={landingPage.tertiaryColor}
                    style={{
                      width: "100%",
                      height: "40px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      cursor: "pointer",
                    }}
                  />
                </div>

                <div>
                  <label
                    style={{
                      display: "block",
                      fontWeight: "500",
                      marginBottom: "8px",
                    }}
                  >
                    Quaternary Color
                  </label>
                  <input
                    type="color"
                    name="quaternaryColor"
                    defaultValue={landingPage.quaternaryColor}
                    style={{
                      width: "100%",
                      height: "40px",
                      border: "1px solid #ddd",
                      borderRadius: "6px",
                      cursor: "pointer",
                    }}
                  />
                </div>

                <button
                  type="submit"
                  style={{
                    gridColumn: "1 / -1",
                    background: "#00c853",
                    color: "white",
                    border: "none",
                    padding: "12px",
                    borderRadius: "6px",
                    fontSize: "16px",
                    fontWeight: "600",
                    cursor: "pointer",
                  }}
                >
                  Save Changes
                </button>
              </form>
            ) : (
              <div
                style={{
                  background: "white",
                  padding: "30px",
                  borderRadius: "12px",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
                }}
              >
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(2, 1fr)",
                    gap: "20px",
                  }}
                >
                  <div>
                    <div
                      style={{
                        color: "#666",
                        fontSize: "12px",
                        fontWeight: "500",
                      }}
                    >
                      HOTEL NAME
                    </div>
                    <div
                      style={{
                        fontSize: "16px",
                        fontWeight: "500",
                        marginTop: "4px",
                      }}
                    >
                      {landingPage.hotelName}
                    </div>
                  </div>
                  <div>
                    <div
                      style={{
                        color: "#666",
                        fontSize: "12px",
                        fontWeight: "500",
                      }}
                    >
                      SUBTITLE
                    </div>
                    <div
                      style={{
                        fontSize: "16px",
                        fontWeight: "500",
                        marginTop: "4px",
                      }}
                    >
                      {landingPage.subtitle}
                    </div>
                  </div>
                  <div style={{ gridColumn: "1 / -1" }}>
                    <div
                      style={{
                        color: "#666",
                        fontSize: "12px",
                        fontWeight: "500",
                      }}
                    >
                      WELCOME MESSAGE
                    </div>
                    <div style={{ fontSize: "16px", marginTop: "4px" }}>
                      {landingPage.welcomeMessage || "N/A"}
                    </div>
                  </div>
                  <div>
                    <div
                      style={{
                        color: "#666",
                        fontSize: "12px",
                        fontWeight: "500",
                      }}
                    >
                      PRIMARY COLOR
                    </div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        marginTop: "4px",
                      }}
                    >
                      <div
                        style={{
                          width: "24px",
                          height: "24px",
                          background: landingPage.primaryColor,
                          borderRadius: "4px",
                        }}
                      />
                      <span>{landingPage.primaryColor}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Rooms Tab */}
        {activeTab === "rooms" && (
          <div>
            <h2 style={{ marginTop: 0 }}>Rooms ({rooms.length})</h2>
            <div style={{ display: "grid", gap: "12px" }}>
              {rooms.map((room) => (
                <div
                  key={room.id}
                  style={{
                    background: "white",
                    padding: "16px",
                    borderRadius: "8px",
                    border: `2px solid ${room.isActive ? "#00c853" : "#ccc"}`,
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: "600", fontSize: "16px" }}>
                      Room {room.roomNumber}
                    </div>
                    <div
                      style={{
                        color: "#666",
                        fontSize: "14px",
                        marginTop: "4px",
                      }}
                    >
                      Chromecast: {room.chromecastIp}
                    </div>
                    <div
                      style={{
                        color: "#666",
                        fontSize: "14px",
                        marginTop: "2px",
                      }}
                    >
                      Code: <strong>{room.pairingCode}</strong>
                    </div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div
                      style={{
                        display: "inline-block",
                        background: room.isActive ? "#e8f5e9" : "#f5f5f5",
                        color: room.isActive ? "#00c853" : "#999",
                        padding: "4px 12px",
                        borderRadius: "20px",
                        fontSize: "12px",
                        fontWeight: "500",
                      }}
                    >
                      {room.isActive ? "✓ Active" : "Inactive"}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Sessions Tab */}
        {activeTab === "sessions" && (
          <div>
            <h2 style={{ marginTop: 0 }}>
              Active Cast Sessions ({sessions.length})
            </h2>
            {sessions.length === 0 ? (
              <div
                style={{
                  background: "white",
                  padding: "40px",
                  borderRadius: "8px",
                  textAlign: "center",
                  color: "#999",
                }}
              >
                No active sessions at the moment
              </div>
            ) : (
              <div style={{ display: "grid", gap: "12px" }}>
                {sessions.map((session) => (
                  <div
                    key={session.guestSessionId}
                    style={{
                      background: "white",
                      padding: "16px",
                      borderRadius: "8px",
                      border: "1px solid #e0e0e0",
                    }}
                  >
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(2, 1fr)",
                        gap: "16px",
                      }}
                    >
                      <div>
                        <div
                          style={{
                            color: "#666",
                            fontSize: "12px",
                            fontWeight: "500",
                          }}
                        >
                          ROOM
                        </div>
                        <div
                          style={{
                            fontSize: "16px",
                            fontWeight: "600",
                            marginTop: "4px",
                          }}
                        >
                          {session.roomNumber}
                        </div>
                      </div>
                      <div>
                        <div
                          style={{
                            color: "#666",
                            fontSize: "12px",
                            fontWeight: "500",
                          }}
                        >
                          CHROMECAST
                        </div>
                        <div style={{ fontSize: "14px", marginTop: "4px" }}>
                          {session.chromecastIp}
                        </div>
                      </div>
                      <div style={{ gridColumn: "1 / -1" }}>
                        <div
                          style={{
                            color: "#666",
                            fontSize: "12px",
                            fontWeight: "500",
                          }}
                        >
                          EXPIRES
                        </div>
                        <div style={{ fontSize: "14px", marginTop: "4px" }}>
                          {new Date(session.expiresAt).toLocaleString()}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
