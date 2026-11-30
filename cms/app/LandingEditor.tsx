"use client";

import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";

type Instruction = {
  id: string;
  stepNumber: number;
  title: string;
  description: string;
  iconType?: string | null;
};

type LandingPayload = {
  id: string;
  hotelName: string;
  subtitle: string;
  welcomeTitle: string;
  welcomeMessage?: string | null;
  guestName?: string | null;
  logoUrl?: string | null;
  backgroundImageUrl?: string | null;
  heroImageUrl?: string | null;
  primaryColor: string;
  secondaryColor: string;
  tertiaryColor: string;
  quaternaryColor: string;
  showTemperature: boolean;
  showDateTime: boolean;
  footerCredit?: string | null;
  pairingSiteHost?: string | null;
  remoteHint?: string | null;
  weatherLabel?: string | null;
  weatherDisplay?: string | null;
  tvBackgroundImageUrl?: string | null;
  tvNavItems?: unknown;
  instructions: Instruction[];
};

type Props = {
  backendUrl: string;
  token: string;
};

const inputStyle: CSSProperties = {
  padding: "10px",
  border: "1px solid var(--line)",
  borderRadius: "6px",
  fontFamily: "Inter, Arial",
  width: "100%",
};

export default function LandingEditor({ backendUrl, token }: Props) {
  const [landing, setLanding] = useState<LandingPayload | null>(null);
  const [tvNavJson, setTvNavJson] = useState("");
  const [instrEdits, setInstrEdits] = useState<Record<string, Instruction>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch(`${backendUrl}/api/landing-page`);
      if (!res.ok) throw new Error("Failed to load");
      const data = (await res.json()) as LandingPayload;
      setLanding(data);
      setTvNavJson(
        JSON.stringify(data.tvNavItems ?? [], null, 2),
      );
      const map: Record<string, Instruction> = {};
      for (const i of data.instructions) {
        map[i.id] = { ...i };
      }
      setInstrEdits(map);
    } catch {
      setMessage("Could not load landing configuration.");
    } finally {
      setLoading(false);
    }
  }, [backendUrl]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!landing) return;
    setSaving(true);
    setMessage(null);
    try {
      let parsedNav: unknown = landing.tvNavItems;
      try {
        parsedNav = tvNavJson.trim() ? JSON.parse(tvNavJson) : null;
      } catch {
        setMessage("TV navigation JSON is invalid.");
        setSaving(false);
        return;
      }

      const body = {
        hotelName: landing.hotelName,
        subtitle: landing.subtitle,
        welcomeTitle: landing.welcomeTitle,
        welcomeMessage: landing.welcomeMessage || null,
        guestName: landing.guestName || null,
        logoUrl: landing.logoUrl || null,
        backgroundImageUrl: landing.backgroundImageUrl || null,
        heroImageUrl: landing.heroImageUrl || null,
        primaryColor: landing.primaryColor,
        secondaryColor: landing.secondaryColor,
        tertiaryColor: landing.tertiaryColor,
        quaternaryColor: landing.quaternaryColor,
        showTemperature: landing.showTemperature,
        showDateTime: landing.showDateTime,
        footerCredit: landing.footerCredit || null,
        pairingSiteHost: landing.pairingSiteHost || null,
        remoteHint: landing.remoteHint || null,
        weatherLabel: landing.weatherLabel || null,
        weatherDisplay: landing.weatherDisplay || null,
        tvBackgroundImageUrl: landing.tvBackgroundImageUrl || null,
        tvNavItems: parsedNav as unknown[],
      };

      const putRes = await fetch(`${backendUrl}/api/landing-page`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      if (!putRes.ok) throw new Error("Save failed");

      for (const inst of landing.instructions) {
        const edited = instrEdits[inst.id];
        if (!edited) continue;
        const patchRes = await fetch(
          `${backendUrl}/api/landing-page/instructions/${inst.id}`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              stepNumber: edited.stepNumber,
              title: edited.title,
              description: edited.description,
              iconType: edited.iconType || null,
              sortOrder: edited.stepNumber,
            }),
          },
        );
        if (!patchRes.ok) throw new Error("Instruction save failed");
      }

      setMessage("Saved successfully.");
      await load();
    } catch {
      setMessage("Save failed. Check your session and try again.");
    } finally {
      setSaving(false);
    }
  };

  if (loading || !landing) {
    return (
      <p style={{ color: "var(--muted)" }}>
        {loading ? "Loading landing configuration…" : "Nothing to edit."}
      </p>
    );
  }

  const update = (field: keyof LandingPayload, value: string | boolean) => {
    setLanding((L) => (L ? { ...L, [field]: value } : L));
  };

  return (
    <div style={{ display: "grid", gap: "24px" }}>
      <p style={{ margin: 0, color: "var(--muted)", maxWidth: "720px", lineHeight: 1.6 }}>
        Content here drives the guest site on{" "}
        <strong>port 5173</strong>: enterprise casting instructions (default), and the TV
        home layout when opened with{" "}
        <code style={{ background: "var(--line)", padding: "2px 6px", borderRadius: 4 }}>
          ?view=tv&amp;room=ROOM
        </code>
        . The API runs on <strong>port 4000</strong>; the admin CMS is on{" "}
        <strong>port 3000</strong> (not 4000).
      </p>

      {message ? (
        <div
          style={{
            padding: "12px 16px",
            borderRadius: 8,
            background: message.includes("fail") ? "var(--danger-soft)" : "var(--success-soft)",
            color: message.includes("fail") ? "var(--danger)" : "var(--success)",
          }}
        >
          {message}
        </div>
      ) : null}

      <section
        style={{
          background: "white",
          padding: "24px",
          borderRadius: "12px",
          boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
        }}
      >
        <h3 style={{ marginTop: 0 }}>Headlines &amp; copy</h3>
        <div style={{ display: "grid", gap: "12px" }}>
          <label>
            Main headline (casting page)
            <input
              style={inputStyle}
              value={landing.welcomeTitle}
              onChange={(e) => update("welcomeTitle", e.target.value)}
            />
          </label>
          <label>
            Hotel / brand name
            <input
              style={inputStyle}
              value={landing.hotelName}
              onChange={(e) => update("hotelName", e.target.value)}
            />
          </label>
          <label>
            Subtitle
            <input
              style={inputStyle}
              value={landing.subtitle}
              onChange={(e) => update("subtitle", e.target.value)}
            />
          </label>
          <label>
            Welcome message (optional)
            <textarea
              style={{ ...inputStyle, minHeight: 72 }}
              value={landing.welcomeMessage ?? ""}
              onChange={(e) => update("welcomeMessage", e.target.value)}
            />
          </label>
          <label>
            Guest display name (TV home)
            <input
              style={inputStyle}
              value={landing.guestName ?? ""}
              onChange={(e) => update("guestName", e.target.value)}
              placeholder="e.g. MR. TAN"
            />
          </label>
        </div>
      </section>

      <section
        style={{
          background: "white",
          padding: "24px",
          borderRadius: "12px",
          boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
        }}
      >
        <h3 style={{ marginTop: 0 }}>Images &amp; URLs</h3>
        <div style={{ display: "grid", gap: "12px" }}>
          <label>
            Logo URL
            <input
              style={inputStyle}
              value={landing.logoUrl ?? ""}
              onChange={(e) => update("logoUrl", e.target.value)}
              placeholder="https://..."
            />
          </label>
          <label>
            Hero image (casting page, right column)
            <input
              style={inputStyle}
              value={landing.heroImageUrl ?? ""}
              onChange={(e) => update("heroImageUrl", e.target.value)}
              placeholder="https://..."
            />
          </label>
          <label>
            Fallback / ambient background URL
            <input
              style={inputStyle}
              value={landing.backgroundImageUrl ?? ""}
              onChange={(e) => update("backgroundImageUrl", e.target.value)}
            />
          </label>
          <label>
            TV home full-screen background
            <input
              style={inputStyle}
              value={landing.tvBackgroundImageUrl ?? ""}
              onChange={(e) => update("tvBackgroundImageUrl", e.target.value)}
            />
          </label>
          <label>
            Pairing site host (QR &amp; links), e.g.{" "}
            <code>guest.example.com</code> or <code>localhost:5173</code>
            <input
              style={inputStyle}
              value={landing.pairingSiteHost ?? ""}
              onChange={(e) => update("pairingSiteHost", e.target.value)}
              placeholder="4623.tvcast.io"
            />
          </label>
        </div>
      </section>

      <section
        style={{
          background: "white",
          padding: "24px",
          borderRadius: "12px",
          boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
        }}
      >
        <h3 style={{ marginTop: 0 }}>Footer &amp; weather</h3>
        <div style={{ display: "grid", gap: "12px" }}>
          <label>
            Footer credit
            <input
              style={inputStyle}
              value={landing.footerCredit ?? ""}
              onChange={(e) => update("footerCredit", e.target.value)}
            />
          </label>
          <label>
            Remote hint (aside on casting page)
            <textarea
              style={{ ...inputStyle, minHeight: 80 }}
              value={landing.remoteHint ?? ""}
              onChange={(e) => update("remoteHint", e.target.value)}
            />
          </label>
          <label>
            Weather label
            <input
              style={inputStyle}
              value={landing.weatherLabel ?? ""}
              onChange={(e) => update("weatherLabel", e.target.value)}
            />
          </label>
          <label>
            Weather display value
            <input
              style={inputStyle}
              value={landing.weatherDisplay ?? ""}
              onChange={(e) => update("weatherDisplay", e.target.value)}
              placeholder="18°C"
            />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="checkbox"
              checked={landing.showDateTime}
              onChange={(e) => update("showDateTime", e.target.checked)}
            />
            Show date &amp; time on TV home
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="checkbox"
              checked={landing.showTemperature}
              onChange={(e) => update("showTemperature", e.target.checked)}
            />
            Show weather block on TV home
          </label>
        </div>
      </section>

      <section
        style={{
          background: "white",
          padding: "24px",
          borderRadius: "12px",
          boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
        }}
      >
        <h3 style={{ marginTop: 0 }}>TV top navigation (JSON)</h3>
        <p style={{ marginTop: 0, fontSize: "13px", color: "var(--muted)" }}>
          Array of objects:{" "}
          <code>{`{ "label": "CAST", "icon": "cast", "highlight": true }`}</code>
          . Icons: radio, tv, cast, link, wifi, concierge.
        </p>
        <textarea
          style={{ ...inputStyle, fontFamily: "monospace", fontSize: 12, minHeight: 160 }}
          value={tvNavJson}
          onChange={(e) => setTvNavJson(e.target.value)}
        />
      </section>

      <section
        style={{
          background: "white",
          padding: "24px",
          borderRadius: "12px",
          boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
        }}
      >
        <h3 style={{ marginTop: 0 }}>Instruction cards</h3>
        <p style={{ fontSize: "13px", color: "var(--muted)", marginTop: 0 }}>
          Use **double asterisks** around words for bold. Set icon type on a step to{" "}
          <code>qr</code> (shows pairing QR) or <code>cast</code> (Cast glyph).
        </p>
        <div style={{ display: "grid", gap: "16px" }}>
          {landing.instructions.map((inst) => {
            const row = instrEdits[inst.id] ?? inst;
            return (
              <div
                key={inst.id}
                style={{
                  border: "1px solid var(--line)",
                  borderRadius: 8,
                  padding: 12,
                }}
              >
                <div style={{ fontSize: "12px", color: "var(--muted)", marginBottom: 8 }}>
                  Step {row.stepNumber}
                </div>
                <input
                  style={{ ...inputStyle, marginBottom: 8 }}
                  value={row.title}
                  onChange={(e) =>
                    setInstrEdits((m) => ({
                      ...m,
                      [inst.id]: { ...row, title: e.target.value },
                    }))
                  }
                />
                <textarea
                  style={{ ...inputStyle, minHeight: 72 }}
                  value={row.description}
                  onChange={(e) =>
                    setInstrEdits((m) => ({
                      ...m,
                      [inst.id]: { ...row, description: e.target.value },
                    }))
                  }
                />
                <label style={{ fontSize: "13px", marginTop: 8, display: "block" }}>
                  Icon type (optional)
                  <input
                    style={{ ...inputStyle, marginTop: 4 }}
                    value={row.iconType ?? ""}
                    onChange={(e) =>
                      setInstrEdits((m) => ({
                        ...m,
                        [inst.id]: { ...row, iconType: e.target.value || null },
                      }))
                    }
                    placeholder="qr | cast"
                  />
                </label>
              </div>
            );
          })}
        </div>
      </section>

      <button
        type="button"
        onClick={save}
        disabled={saving}
        style={{
          padding: "14px 28px",
          background: saving ? "var(--muted)" : "var(--accent)",
          color: "white",
          border: "none",
          borderRadius: "8px",
          cursor: saving ? "default" : "pointer",
          fontWeight: 600,
          fontSize: "15px",
          justifySelf: "start",
        }}
      >
        {saving ? "Saving…" : "Save landing & instructions"}
      </button>
    </div>
  );
}
