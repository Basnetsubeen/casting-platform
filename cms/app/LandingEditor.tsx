"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { tvAppOrigin } from "./lib/cms-config";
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
  castProgram?: {heading:string;format:"banner"|"cinema"; slides:{type:"IMAGE"|"VIDEO";url:string;seconds:number}[]};
  heroImageUrl?: string | null;
  primaryColor: string;
  secondaryColor: string;
  tertiaryColor: string;
  quaternaryColor: string;
  showTemperature: boolean;
  showDateTime: boolean;
  footerCredit?: string | null;
  pairingSiteHost?: string | null;
  websiteUrl?: string | null;
  remoteHint?: string | null;
  weatherLabel?: string | null;
  weatherDisplay?: string | null;
  tvBackgroundImageUrl?: string | null;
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

function CastingPreview({ draft }: { draft: LandingPayload }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [scale, setScale] = useState(1);
  const origin = typeof window !== "undefined" && !process.env.NEXT_PUBLIC_TV_APP_URL
    ? window.location.protocol + "//" + window.location.hostname + ":5173" : tvAppOrigin;

  useEffect(() => {
    const box = frame.current?.parentElement;
    if (!open || !box) return;
    const resize = new ResizeObserver(() => setScale(box.clientWidth / 1280));
    resize.observe(box);
    const onReady = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow && e.origin === new URL(origin).origin &&
          e.data?.type === "cast-preview-ready") setReady(true);
    };
    window.addEventListener("message", onReady);
    return () => {
      resize.disconnect();
      window.removeEventListener("message", onReady);
    };
  }, [open, origin]);

  useEffect(() => {
    if (!ready || !open) return;
    const timer = setTimeout(() => {
      frame.current?.contentWindow?.postMessage({ type: "cast-preview", draft }, new URL(origin).origin);
    }, 120);
    return () => clearTimeout(timer);
  }, [draft, ready, open, origin]);

  return (
    <section>
      <button type="button" className="btn" aria-expanded={open} onClick={() => {
        setReady(false);
        setOpen(!open);
      }}>{open ? "Hide preview" : "Preview casting page"}</button>
      {open && <>
        <p style={{ color: "var(--muted)" }}>{ready
          ? "Draft preview · Live room codes and guest details are hidden."
          : "Waiting for the TV app. Check the TV service if the preview stays blank."}</p>
        <div style={{ position: "relative", width: "100%", aspectRatio: "16/9", overflow: "hidden", background: "#101820", borderRadius: 12 }}>
          <iframe ref={frame} title="Casting draft" src={origin + "/?view=cast&preview=1&room=Preview"}
            referrerPolicy="origin" style={{ position: "absolute", top: 0, left: 0, display: "block", width: 1280, maxWidth: "none", height: 720,
              border: 0, transformOrigin: "top left", transform: "scale(" + scale + ")" }} />
        </div>
      </>}
    </section>
  );
}

export default function LandingEditor({ backendUrl, token }: Props) {
  type Program=NonNullable<LandingPayload["castProgram"]>;
  const [library,assets]=useState<{title:string;url:string;type:"VIDEO"|"IMAGE"}[]>([]);
  useEffect(()=>{
    const controller=new AbortController();
    fetch(backendUrl+"/api/library",{headers:{Authorization:"Bearer "+token},signal:controller.signal})
      .then(r=>r.ok?r.json():null).then(data=>assets((data?.items??[]).filter((a:any)=>a.uploaded && a.isActive && ["IMAGE","VIDEO"].includes(a.type))))
      .catch(()=>assets([]));
    return ()=>controller.abort();
  },[backendUrl,token]);
  const [landing, setLanding] = useState<LandingPayload | null>(null);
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
      const body = {
        hotelName: landing.hotelName,
        subtitle: landing.subtitle,
        welcomeTitle: landing.welcomeTitle,
        welcomeMessage: landing.welcomeMessage || null,
        guestName: landing.guestName || null,
        logoUrl: landing.logoUrl || null,
        backgroundImageUrl: landing.backgroundImageUrl || null,
        castProgram:landing.castProgram,
        heroImageUrl: landing.heroImageUrl || null,
        primaryColor: landing.primaryColor,
        secondaryColor: landing.secondaryColor,
        tertiaryColor: landing.tertiaryColor,
        quaternaryColor: landing.quaternaryColor,
        showTemperature: landing.showTemperature,
        showDateTime: landing.showDateTime,
        footerCredit: landing.footerCredit || null,
        pairingSiteHost: landing.pairingSiteHost || null,
        websiteUrl: landing.websiteUrl || null,
        remoteHint: landing.remoteHint || null,
        weatherLabel: landing.weatherLabel || null,
        weatherDisplay: landing.weatherDisplay || null,
        tvBackgroundImageUrl: landing.tvBackgroundImageUrl || null,
      };

      const putRes = await fetch(`${backendUrl}/api/landing-page`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      if (!putRes.ok) {
        const error=await putRes.json().catch(()=>null);
        setMessage("Save failed. "+(error?.message ?? "Check the selected files, URLs and durations."));
        return;
      }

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

      await load();
      setMessage("Saved successfully.");
    } catch {
      setMessage("Save failed. Check your session and try again.");
    } finally {
      setSaving(false);
    }
  };

  if (loading || !landing) {
    return (
      <p style={{ color: "var(--muted)" }}>
        {loading ? "Loading landing configuration…" : <>{message} <button type="button" className="btn" onClick={load}>Retry</button></>}
      </p>
    );
  }

  const program:Program=landing.castProgram ?? {heading:"Cast to this TV",format:"cinema",slides:[]};
  const changeProgram=(patch:Partial<Program>)=>setLanding(old=>old && {...old,castProgram:{...program,...patch}});
  const editSlides=(fn:(rows:Program["slides"])=>void)=>{
    const slides=program.slides.map(s=>({...s}));fn(slides);changeProgram({slides});
  };
  const update = (field: keyof LandingPayload, value: string | boolean) => {
    setLanding((L) => (L ? { ...L, [field]: value } : L));
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "24px" }}>
      <CastingPreview draft={{
        ...landing, guestName: null, pairingSiteHost: null,
        instructions: landing.instructions.map((inst) => {
          const row = instrEdits[inst.id] ?? inst;
          return { ...row, sortOrder: row.stepNumber };
        }),
      }} />

      <section style={{border:"1px solid var(--line)",padding:20,background:"var(--surface,white)",borderRadius:14,display:"grid",gap:14}}>
        <h3 style={{margin:0}}>Casting screen</h3>
        <label>Screen title<input style={inputStyle} maxLength={36} value={program.heading} onChange={e=>changeProgram({heading:e.target.value})}/></label>
        <label>Media placement<select style={inputStyle} value={program.format} onChange={e=>changeProgram({format:e.target.value as Program["format"]})}>
          <option value="cinema">Full height behind the pairing code</option>
          <option value="banner">Wide banner above the steps</option>
        </select></label>
        <p style={{margin:0}}>Photos and silent videos play in order. Set a time limit for each clip. Leave the list empty to use the hero image.</p>
        {program.slides.map((slide,i)=><div key={i} style={{display:"grid",gap:10,padding:14,borderLeft:"3px solid var(--accent,#007470)",background:"var(--canvas)"}}>
          <strong>{i+1} · {library.find(file=>file.url===slide.url)?.title ?? (slide.type==="VIDEO"?"Video":"Photo")}</strong>
          <label>Upload or HTTPS URL<input style={inputStyle} value={slide.url} onChange={e=>editSlides(rows=>rows[i].url=e.target.value)} placeholder="https://…"/></label>
          <div style={{display:"flex",alignItems:"end",flexWrap:"wrap",gap:10}}>
            <label>Seconds<input style={{...inputStyle,maxWidth:96,display:"block"}} type="number" min={4} max={180} value={slide.seconds} onChange={e=>editSlides(rows=>rows[i].seconds=Number(e.target.value))}/></label>
            {([-1,1] as const).map(dir=><button type="button" className="btn" key={dir} disabled={!program.slides[i+dir]} onClick={()=>editSlides(rows=>{rows.splice(i+dir,0,...rows.splice(i,1))})}>{dir<0?"Move up":"Move down"}</button>)}
            <button type="button" className="btn" onClick={()=>editSlides(rows=>rows.splice(i,1))}>Remove</button>
          </div>
        </div>)}
        <select aria-label="Add from media library" style={inputStyle} disabled={!library.length || program.slides.length>=16} value="" onChange={e=>{
          const file=library[Number(e.target.value)];if(file) editSlides(rows=>rows.push({type:file.type,url:file.url,seconds:file.type==="VIDEO"?30:10}));
        }}>
          <option value="">{library.length?"Add from media library…":"Upload photos or video in the media library to pick them here"}</option>
          {library.map((a,i)=><option key={a.url} value={i}>{a.title} · {a.type}</option>)}
        </select>
        <div style={{display:"flex",gap:10}}>
          {(["IMAGE","VIDEO"] as const).map(type=><button className="btn" type="button" key={type} disabled={program.slides.length>=16} onClick={()=>editSlides(rows=>rows.push({type,url:"",seconds:type==="VIDEO"?30:10}))}>
            {type==="IMAGE"?"Add photo URL":"Add video URL"}</button>)}
        </div>
      </section>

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
            Welcome line (casting page)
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
            Hero image (casting fallback)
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
            TV home image URL
            <input
              style={inputStyle}
              value={landing.tvBackgroundImageUrl ?? ""}
              onChange={(e) => update("tvBackgroundImageUrl", e.target.value)}
            />
          </label>
          <label>
            Pairing site host (QR &amp; links), e.g.{" "}
            <code>guest.example.com</code> or <code>192.168.1.20:5173</code>. Guests' phones must be able to open it.
            <input
              style={inputStyle}
              value={landing.pairingSiteHost ?? ""}
              onChange={(e) => update("pairingSiteHost", e.target.value)}
              placeholder="4623.tvcast.io"
            />
          </label>
          <label>
            Hotel website. Opens on guests' phones after they pair with the TV or sign in to Wi-Fi. Leave empty to turn off.
            <input
              style={inputStyle}
              inputMode="url"
              maxLength={300}
              value={landing.websiteUrl ?? ""}
              onChange={(e) => update("websiteUrl", e.target.value)}
              placeholder="https://www.example-hotel.com"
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
        <h3 style={{ marginTop: 0 }}>Casting steps</h3>
        <p style={{ fontSize: "13px", color: "var(--muted)", marginTop: 0 }}>
          Use **double asterisks** around words for bold. Choose Room pairing code on a step to show a single scannable code alongside the guide.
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
                  Step display
                  <select
                    style={{ ...inputStyle, marginTop: 4 }}
                    value={row.iconType ?? ""}
                    onChange={(e) =>
                      setInstrEdits((m) => ({
                        ...m,
                        [inst.id]: { ...row, iconType: e.target.value || null },
                      }))
                    }
                  >
                    <option value="">Text only</option>
                    <option value="qr">Room pairing code</option>
                    <option value="cast">Cast icon</option>
                    {row.iconType && !["qr", "cast"].includes(row.iconType) &&
                      <option value={row.iconType}>{row.iconType}</option>}
                  </select>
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
