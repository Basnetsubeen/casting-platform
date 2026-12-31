import type { CSSProperties } from "react";

const iconStyle: CSSProperties = {
  width: 28,
  height: 28,
  stroke: "currentColor",
  fill: "none",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
};

export function NavIcon({ name }: { name: string }) {
  switch (name) {
    case "radio":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <circle cx="12" cy="12" r="8" />
          <path d="M4 8v8M20 8v8M8 4l-2 2M16 4l2 2M8 20l-2-2M16 20l2-2" />
        </svg>
      );
    case "videos":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M10 9v6l5-3z" />
        </svg>
      );
    case "music":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <path d="M9 18V5l11-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="17" cy="16" r="3" />
        </svg>
      );
    case "documents":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <path d="M6 3h8l4 4v14H6zM14 3v4h4" />
          <path d="M9 13h6M9 17h4" />
        </svg>
      );
    case "iptv":
    case "tv":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M8 21h8M12 19v2" />
        </svg>
      );
    case "cast":
      return <CastBrandIcon size={28} />;
    case "weather":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <circle cx="8" cy="8" r="3" />
          <path d="M8 2v1.5M2 8h1.5M3.8 3.8l1 1M12.2 3.8l-1 1" />
          <path d="M9 19h9a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.6 1.5A2.8 2.8 0 0 0 9 19z" />
        </svg>
      );
    case "wifi":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0" />
          <circle cx="12" cy="19" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "services":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <path d="M2 19h20M3 16a9 9 0 1 1 18 0ZM12 7V4m-2 0h4M7 13q1-2 3-2.5" />
        </svg>
      );
    case "events":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <rect x="4" y="5" width="16" height="15" rx="2" />
          <path d="M4 10h16M9 3v4M15 3v4" />
        </svg>
      );
    case "gallery":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <circle cx="9" cy="10" r="1.5" />
          <path d="M3 17l5-4 4 3 3-2 6 4" />
        </svg>
      );
    case "page":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6" />
        </svg>
      );
    case "link":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <path d="M10 13a5 5 0 0 1 0-7l1-1a5 5 0 0 1 7 7l-1 1" />
          <path d="M14 11a5 5 0 0 1 0 7l-1 1a5 5 0 0 1-7-7l1-1" />
        </svg>
      );
    case "phone":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.2a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" />
        </svg>
      );
    case "concierge":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <circle cx="12" cy="8" r="4" />
          <path d="M6 21v-2a6 6 0 0 1 12 0v2" />
        </svg>
      );
    case "menus":
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <path d="M8 3v4M16 3v4M5 10h14v2a6 6 0 0 1-6 6v4M11 18h2" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" style={iconStyle} aria-hidden>
          <circle cx="12" cy="12" r="9" />
        </svg>
      );
  }
}

export function CastBrandIcon({ size = 36 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden
      style={{ flexShrink: 0 }}
    >
      <path d="M5 14V8h38v31H25M5 21a18 18 0 0 1 18 18M5 29a10 10 0 0 1 10 10" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"/>
      <circle cx="6" cy="38" r="3" fill="currentColor" />
    </svg>
  );
}
