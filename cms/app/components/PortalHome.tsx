"use client";

import Link from "next/link";
import { appVersion, propertyName } from "../lib/cms-config";

const tileStyle: React.CSSProperties = {
  flex: "1 1 280px",
  maxWidth: "380px",
  minHeight: "220px",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: "16px",
  background: "#e2e8f0",
  borderRadius: "8px",
  border: "1px solid #cbd5e1",
  textDecoration: "none",
  color: "#1e293b",
  padding: "32px 24px",
  transition: "transform 0.15s, box-shadow 0.15s",
  boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
};

export default function PortalHome() {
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
        background: "#f1f5f9",
        fontFamily:
          "system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif",
      }}
    >
      <header
        style={{
          background: "#1e293b",
          color: "#f8fafc",
          padding: "14px 28px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        <div style={{ fontSize: "18px", fontWeight: 700, letterSpacing: "0.02em" }}>
          CASTING TV <span style={{ fontWeight: 400, opacity: 0.85 }}>SERVER</span>
        </div>
        <div
          style={{
            fontSize: "13px",
            opacity: 0.9,
            display: "flex",
            flexWrap: "wrap",
            gap: "16px",
            alignItems: "center",
          }}
        >
          <span>{now}</span>
          <span>Version: {appVersion}</span>
          <span style={{ color: "#34d399" }}>● License: Valid</span>
          <span style={{ opacity: 0.85 }}>{propertyName}</span>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "48px 24px",
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "28px",
            justifyContent: "center",
            alignItems: "stretch",
            maxWidth: "1100px",
            width: "100%",
          }}
        >
          <Link href="/management" style={tileStyle} prefetch>
            <span style={{ fontSize: "56px", lineHeight: 1 }} aria-hidden>
              👔
            </span>
            <span style={{ fontSize: "20px", fontWeight: 700, letterSpacing: "0.06em" }}>
              MANAGEMENT
            </span>
            <span style={{ fontSize: "13px", color: "#64748b", textAlign: "center" }}>
              Daily ops, guest list, monitoring, status dashboards
            </span>
          </Link>

          <Link href="/admin" style={tileStyle} prefetch>
            <span style={{ fontSize: "56px", lineHeight: 1 }} aria-hidden>
              🏨
            </span>
            <span style={{ fontSize: "20px", fontWeight: 700, letterSpacing: "0.06em" }}>
              ADMIN
            </span>
            <span style={{ fontSize: "13px", color: "#64748b", textAlign: "center" }}>
              Guest menus, content, media, TV landing &amp; announcements
            </span>
          </Link>

          <Link href="/config" style={tileStyle} prefetch>
            <span style={{ fontSize: "56px", lineHeight: 1 }} aria-hidden>
              ⚙️
            </span>
            <span style={{ fontSize: "20px", fontWeight: 700, letterSpacing: "0.06em" }}>
              CONFIG
            </span>
            <span style={{ fontSize: "13px", color: "#64748b", textAlign: "center" }}>
              Network, TV platform, backend status, module toggles
            </span>
          </Link>
        </div>
      </main>

      <footer
        style={{
          padding: "16px 28px",
          borderTop: "1px solid #e2e8f0",
          fontSize: "12px",
          color: "#64748b",
          display: "flex",
          flexWrap: "wrap",
          gap: "12px",
          justifyContent: "space-between",
          alignItems: "center",
          background: "#f8fafc",
        }}
      >
        <span>Hospitality casting platform</span>
        <span>Guest TV · port 5173 · API · port 4000</span>
      </footer>
    </div>
  );
}
