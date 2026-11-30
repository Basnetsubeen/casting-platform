"use client";

import Link from "next/link";
import { appVersion, propertyName } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";

const icon = (d: string) => (
  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

const sections = [
  {
    href: "/management",
    title: "Management",
    body: "Daily operations, guest list, active casts and system status.",
    // clipboard with lines
    icon: icon("M9 4h6v3H9zM7 5.5H5.5v15h13v-15H17M8.5 11h7M8.5 14.5h7M8.5 18h4"),
  },
  {
    href: "/admin",
    title: "Guest content",
    body: "Menus, custom pages, room names and the in-room TV welcome screen.",
    // tv
    icon: icon("M3.5 6.5h17v11h-17zM8 20.5h8M12 17.5v3"),
  },
  {
    href: "/config",
    title: "Configuration",
    body: "Network ports, TV platform, backend status and modules.",
    // sliders
    icon: icon("M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4"),
  },
];

export default function PortalHome() {
  const { signOut } = useCmsAuth();
  const now = new Date().toLocaleString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          padding: "18px 32px",
          borderBottom: "1px solid var(--line)",
          background: "var(--surface)",
        }}
      >
        <div>
          <div style={{ fontFamily: "var(--font-serif)", fontSize: "20px" }}>{propertyName}</div>
          <div style={{ fontSize: "13px", color: "var(--muted)" }}>TV server · {now}</div>
        </div>
        <button type="button" className="btn" onClick={signOut}>
          Sign out
        </button>
      </header>

      <main style={{ flex: 1, width: "100%", maxWidth: "1040px", margin: "0 auto", padding: "56px 24px" }}>
        <h1 style={{ margin: "0 0 28px", fontFamily: "var(--font-serif)", fontWeight: 500, fontSize: "30px" }}>
          What would you like to manage?
        </h1>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "20px" }}>
          {sections.map((s) => (
            <Link
              key={s.href}
              href={s.href}
              prefetch
              className="portal-tile"
              style={{
                display: "grid",
                gap: "10px",
                padding: "28px 24px",
                background: "var(--surface)",
                border: "1px solid var(--line)",
                borderRadius: "var(--radius)",
                boxShadow: "var(--shadow)",
                color: "var(--ink)",
                textDecoration: "none",
              }}
            >
              <span style={{ color: "var(--accent)" }}>{s.icon}</span>
              <span style={{ fontSize: "18px", fontWeight: 600 }}>{s.title}</span>
              <span style={{ fontSize: "14px", lineHeight: 1.5, color: "var(--muted)" }}>{s.body}</span>
            </Link>
          ))}
        </div>
      </main>

      <footer style={{ padding: "16px 32px", fontSize: "12px", color: "var(--muted)" }}>
        Hospitality casting platform · v{appVersion}
      </footer>
    </div>
  );
}
