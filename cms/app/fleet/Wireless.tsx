import { useEffect, useState } from "react";
import { Wifi, Plus, Minus, Clock, Gauge } from "lucide-react";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { prepareImage } from "../components/wifi/prepareImage";
import type { PortalSettings, Plan } from "../components/wifi/shared";
import type { Client, Detail } from "./Dashboard";
import "./wireless.css";

type Design = Partial<Omit<PortalSettings, "hotelName" | "networkName" | "roomPlanId">>;
// Prices and data allowances stay each hotel's own.
type Template = Omit<Plan, "id" | "active" | "isFreePlan" | "priceCents" | "description" | "dataMb" | "dataPer" | "slowDownKbps" | "slowUpKbps"> & { use: "free" | "room" | "code" };
export type Wireless = { design: Design; plans: Template[] };
export type Snapshot = { portal: PortalSettings; plans: Plan[]; revision: number };
export type Transition = { before: Snapshot; after: Snapshot };

const palettes = [
  ["Coast", "#00665c", "light", "split", "soft"],
  ["Atelier", "#a54d32", "light", "cover", "pill"],
  ["Nocturne", "#dbc38e", "dark", "card", "square"],
] as const;
const roles = { free: "Free access", room: "Room sign-in", code: "Access codes" };
const dimensions = [
  ["downKbps", "Download (kbps)", 100, 10000000],
  ["upKbps", "Upload (kbps)", 100, 10000000],
  ["durationMinutes", "Minutes", 30, 43200],
  ["maxDevices", "Devices", 1, 20],
] as const;
const fields = [
  [
    "Welcome",
    [
      ["headline", "Headline"],
      ["welcomeText", "Welcome message"],
      ["helpHeading", "Help label"],
      ["helpText", "Support instructions"],
    ],
  ],
  [
    "Free access",
    [
      ["planHeading", "Plan heading"],
      ["termsLabel", "Free tab"],
      ["freeNote", "Description"],
      ["termsButton", "Connect button"],
      ["termsIntro", "Consent text"],
      ["termsTitle", "Terms link"],
      ["termsAccept", "Consent button"],
      ["termsText", "Terms of use"],
    ],
  ],
  [
    "Rooms and codes",
    [
      ["roomHeading", "Room heading"],
      ["roomLabel", "Room tab"],
      ["roomField", "Room field"],
      ["surnameField", "Surname field"],
      ["roomButton", "Room button"],
      ["codeLabel", "Code tab"],
      ["codeHeading", "Code heading"],
      ["codePlaceholder", "Code placeholder"],
      ["codeButton", "Code button"],
      ["codeHint", "Code hint"],
    ],
  ],
  [
    "After sign-in",
    [
      ["onlineHeading", "Connected heading"],
      ["onlineText", "Confirmation"],
      ["tvHeading", "TV button"],
      ["castHeading", "Cast button"],
      ["castNote", "Casting instructions"],
      ["pagesHeading", "Hotel information"],
      ["menusHeading", "Menu heading"],
    ],
  ],
] as const;
const toggles = [
  ["methodTerms", "Accept terms"],
  ["methodCode", "Access code"],
  ["methodRoom", "Room and surname"],
  ["showSpeed", "Show speed"],
  ["showNetwork", "Network name"],
  ["showHelp", "Help button"],
  ["welcomeCast", "Casting"],
  ["welcomeTv", "Eligible live TV"],
  ["welcomeMenus", "Dining menus"],
  ["welcomePages", "Information pages"],
  ["showHotelName", "Name with logo"],
  ["logoPlate", "Logo backing"],
] as const;

function useArtwork(id: string | null) {
  const { token, backendUrl } = useCmsAuth();
  const [src, set] = useState("");
  useEffect(() => {
    set("");
    if (!id || !/^wf-[a-f0-9]{64}$/.test(id)) return;
    const ctrl = new AbortController();
    let url = "";
    fetch(backendUrl + "/api/fleet/hotels/bulk/art/" + id, {
      headers: { Authorization: "Bearer " + token },
      signal: ctrl.signal,
    })
      .then(async (r) => {
        if (!r.ok) return;
        const blob = await r.blob();
        if (!ctrl.signal.aborted) {
          url = URL.createObjectURL(blob);
          set(url);
        }
      })
      .catch(() => {});
    return () => {
      ctrl.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, token, backendUrl]);
  return src;
}

function luminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** White text on the brand colour when it reaches 4.5:1, otherwise near-black. */
function textOn(hex: string): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return "#fff";
  return 1.05 / (luminance(hex) + 0.05) >= 4.5 ? "#fff" : "#111418";
}

const previewFonts = {
  system: "var(--font-sans)",
  serif: "var(--font-serif)",
  rounded: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif',
  mono: "ui-monospace, Menlo, monospace",
};

function Sample({ portal: p, plans }: { portal: PortalSettings; plans: (Plan | Template)[] }) {
  const photo = useArtwork(p.backgroundAssetId),
    logo = useArtwork(p.logoAssetId);
  const free = plans.find((q) => ("use" in q ? q.use === "free" : q.isFreePlan && q.active));
  const methods = [
    { id: "terms", label: p.termsLabel, enabled: p.methodTerms && free },
    { id: "room", label: p.roomLabel, enabled: p.methodRoom },
    { id: "code", label: p.codeLabel, enabled: p.methodCode },
  ].filter((m) => m.enabled);
  const [chosen, choose] = useState("");
  const method =
    methods.find((m) => m.id === chosen)?.id ??
    methods.find((m) => m.id === p.primaryMethod)?.id ??
    methods[0]?.id;
  const [connected, set] = useState(false);
  const shade = "rgba(12,15,25," + p.backgroundDim / 100 + ")";
  return (
    <div className="wf-sample">
      <div
        className={"wf-poster " + p.layout + " " + p.theme}
        style={{
          background: photo
            ? "linear-gradient(" +
              shade +
              "," +
              shade +
              "), url(" +
              photo +
              ") " +
              p.backgroundFocusX +
              "% " +
              p.backgroundFocusY +
              "% / cover"
            : "linear-gradient(145deg," + p.brandColor + ", #162436)",
          fontFamily: previewFonts[p.font],
        }}
      >
        <div className="wf-hero" style={{ textAlign: logo ? p.logoAlign : "left" }}>
          {logo && (
            <img
              src={logo}
              alt="Hotel logo"
              style={{
                height: p.logoSize / 2,
                marginLeft: p.logoAlign === "left" ? 0 : "auto",
                marginRight: p.logoAlign === "right" ? 0 : "auto",
                background: p.logoPlate ? "white" : "transparent",
              }}
            />
          )}
          {(!logo || p.showHotelName) && <b>{p.hotelName}</b>}
          {!connected && (
            <>
              <strong style={{ fontFamily: previewFonts[p.headlineFont] }}>{p.headline}</strong>
              {p.welcomeText}
            </>
          )}
        </div>
        <div className="wf-sheet">
          {p.showNetwork && p.networkName && (
            <div>
              <Wifi size={16} /> {p.networkName}
            </div>
          )}
          {!connected && methods.length > 1 && (
            <div className="wf-methods" role="group" aria-label="Preview sign-in method">
              {methods.map((m) => (
                <button key={m.id} type="button" aria-pressed={method === m.id} onClick={() => choose(m.id)}>
                  {m.label}
                </button>
              ))}
            </div>
          )}
          {connected ? (
            <>
              <h4>{p.onlineHeading}</h4>
              {p.onlineText}
              {[
                p.welcomeCast && p.castHeading,
                p.welcomeTv && p.tvHeading,
                p.welcomeMenus && p.menusHeading,
                p.welcomePages && p.pagesHeading,
              ]
                .filter(Boolean)
                .map((s, i) => (
                  <div key={i}>{s}</div>
                ))}
            </>
          ) : !method ? (
            <div>Wi-Fi access unavailable</div>
          ) : (
            <>
              <h4>
                {method === "terms"
                  ? p.planHeading || free?.name
                  : method === "room"
                    ? p.roomHeading
                    : p.codeHeading}
              </h4>
              {method === "terms" && free ? (
                <>
                  <Clock size={13} /> {free.durationMinutes} min{" "}
                  {p.showSpeed && (
                    <>
                      <Gauge size={13} /> {free.downKbps / 1000} Mbps
                    </>
                  )}
                  <div>{p.freeNote}</div>
                  <details className="wf-note">
                    <summary>
                      {p.termsIntro} {p.termsTitle}
                    </summary>
                    {p.termsText}
                  </details>
                </>
              ) : method === "room" ? (
                <>
                  <div className="wf-field">{p.roomField}</div>
                  <div className="wf-field">{p.surnameField}</div>
                </>
              ) : (
                <>
                  {p.codeHint}
                  <div className="wf-field">{p.codePlaceholder}</div>
                </>
              )}
              <div
                className="wf-cta"
                style={{
                  background: p.brandColor,
                  color: textOn(p.brandColor),
                  borderRadius: p.buttonShape === "pill" ? 30 : p.buttonShape === "soft" ? 10 : 2,
                }}
              >
                {method === "terms" ? p.termsButton : method === "room" ? p.roomButton : p.codeButton}
              </div>
            </>
          )}
          {p.showHelp && (
            <details className="wf-note">
              <summary>{p.helpHeading}</summary>
              {p.helpText}
            </details>
          )}
        </div>
      </div>
      <button type="button" className="fl-link" onClick={() => set(!connected)}>
        {connected ? "Show sign-in" : "Show connected screen"}
      </button>
      <small>
        Preview · {p.layout} · {p.theme}.{" "}
        {(p.backgroundAssetId && !photo) || (p.logoAssetId && !logo)
          ? "Local artwork stays at the hotel."
          : ""}{" "}
        Guest links depend on availability.
      </small>
    </div>
  );
}

export function WirelessEditor({
  value,
  update,
  call,
  hotel,
  uploading,
  busy,
}: {
  value: Wireless;
  update: (v: Wireless) => void;
  call: Client;
  hotel?: string;
  uploading: (v: boolean) => void;
  busy: boolean;
}) {
  const [source, load] = useState<Snapshot>();
  const [error, fail] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    load(undefined);
    fail("");
    if (hotel)
      call("/" + hotel, undefined, ctrl.signal)
        .then((r) => {
          if (ctrl.signal.aborted) return;
          const info = (r as Detail).inventory?.configuration?.wifi;
          if (!info) throw Error("This hotel has not reported Wi-Fi settings.");
          load(info);
        })
        .catch((e) => {
          if (!ctrl.signal.aborted) fail(e.message);
        });
    return () => ctrl.abort();
  }, [hotel, call]);
  const { design, plans } = value;
  function patch<K extends keyof Design>(key: K, v: Design[K]) {
    const next = { ...design, [key]: v };
    if (v === undefined) delete next[key];
    update({ ...value, design: next });
  }
  const change = (i: number, data: Partial<Template>) =>
    update({ ...value, plans: plans.map((q, j) => (i === j ? { ...q, ...data } : q)) });
  async function upload(file: File, key: "logoAssetId" | "backgroundAssetId") {
    uploading(true);
    fail("");
    try {
      if (file.size > 30 * 1024 * 1024) throw Error("Select an image smaller than 30 MB.");
      const logo = key === "logoAssetId";
      const { mime, dataBase64 } = await prepareImage(file, logo ? "logo" : "photo", logo ? 800 : 1920);
      const result = (await call("/bulk/art", { mime, dataBase64 })) as { id: string };
      patch(key, result.id);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      uploading(false);
    }
  }
  const font = ["system", "serif", "rounded", "mono"];
  return (
    <fieldset disabled={busy} className="wf-editor">
      {error && (
        <p role="alert" className="fl-warning">
          {error}
        </p>
      )}
      <h3>Portal design</h3>
      <p>Only changed fields publish. Each hotel keeps its own name and network.</p>
      <div className="wf-palettes">
        {palettes.map(([name, brandColor, theme, layout, buttonShape]) => (
          <button
            type="button"
            key={name}
            aria-pressed={
              design.brandColor === brandColor &&
              design.layout === layout &&
              design.theme === theme &&
              design.buttonShape === buttonShape
            }
            onClick={() =>
              update({ ...value, design: { ...design, brandColor, theme, layout, buttonShape } })
            }
          >
            <span style={{ background: brandColor }} />
            {name}
          </button>
        ))}
      </div>
      <div className="wf-fields">
        <div>
          <label>
            Brand colour
            <input
              type="color"
              value={design.brandColor ?? source?.portal.brandColor ?? "#00665c"}
              onChange={(e) => patch("brandColor", e.target.value)}
            />
          </label>
          {design.brandColor && (
            <button className="fl-link" type="button" onClick={() => patch("brandColor", undefined)}>
              Keep local colour
            </button>
          )}
        </div>
        {(
          [
            ["layout", "Layout", ["card", "cover", "split"]],
            ["theme", "Theme", ["light", "dark"]],
            ["buttonShape", "Buttons", ["pill", "soft", "square"]],
            ["headlineFont", "Headline font", font],
            ["font", "Body font", font],
            ["logoAlign", "Logo position", ["left", "center", "right"]],
            ["primaryMethod", "Preferred access", ["terms", "code", "room"]],
          ] as const
        ).map(([k, label, options]) => (
          <label key={k}>
            {label}
            <select
              value={design[k] ?? ""}
              onChange={(e) => patch(k, (e.target.value || undefined) as Design[typeof k])}
            >
              <option value="">Keep local</option>
              {options.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {source && (
        <>
          <small>Sample using {hotel}</small>
          <Sample portal={{ ...source.portal, ...design }} plans={[...plans, ...source.plans]} />
        </>
      )}
      <details>
        <summary>Logo and photography</summary>
        {(["logoAssetId", "backgroundAssetId"] as const).map((k) => (
          <div key={k}>
            <label>
              {k === "logoAssetId" ? "Logo" : "Background photo"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void upload(f, k);
                  e.target.value = "";
                }}
              />
            </label>
            <div className="fl-actions">
              {design[k] ? "New image" : design[k] === null ? "Remove" : "Keep local"}
              <button className="fl-link" onClick={() => patch(k, null)}>
                Remove image
              </button>
              <button className="fl-link" onClick={() => patch(k, undefined)}>
                Keep local
              </button>
            </div>
          </div>
        ))}
        <div className="wf-fields">
          {(
            [
              ["backgroundDim", "Shade %", 0, 80],
              ["backgroundFocusX", "Horizontal focus %", 0, 100],
              ["backgroundFocusY", "Vertical focus %", 0, 100],
              ["logoSize", "Logo height", 24, 160],
            ] as const
          ).map(([k, label, min, max]) => (
            <label key={k}>
              {label}
              <input
                type="number"
                placeholder="Keep local"
                min={min}
                max={max}
                value={design[k] ?? ""}
                onChange={(e) => patch(k, e.target.value === "" ? undefined : +e.target.value)}
              />
            </label>
          ))}
        </div>
      </details>
      <details>
        <summary>Sign-in methods and visibility</summary>
        <div className="wf-fields">
          {toggles.map(([k, label]) => (
            <label key={k}>
              {label}
              <select
                value={String(design[k] ?? "")}
                onChange={(e) => patch(k, e.target.value === "" ? undefined : e.target.value === "true")}
              >
                <option value="">Keep local</option>
                <option value="true">On</option>
                <option value="false">Off</option>
              </select>
            </label>
          ))}
        </div>
      </details>
      {fields.map(([name, controls]) => (
        <details key={name}>
          <summary>{name}</summary>
          {controls.map(([key, label]) => (
            <label key={key}>
              {label}
              <textarea
                aria-label={label}
                rows={key === "termsText" ? 5 : 2}
                placeholder="Keep local"
                value={design[key] ?? ""}
                onChange={(e) => patch(key, e.target.value || undefined)}
              />
            </label>
          ))}
        </details>
      ))}
      <div className="fl-actions">
        <small>{Object.keys(design).length} design fields selected</small>
        <button className="fl-link" onClick={() => update({ ...value, design: {} })}>
          Clear design changes
        </button>
      </div>
      <h3>Wi-Fi plans</h3>
      <p>
        Names match existing plans at each hotel. Matching plans are updated and activated. New names create
        plans. Assigning a free or room plan replaces that assignment. Enable the corresponding method under
        Sign-in methods and visibility.
      </p>
      {plans.map((plan, i) => (
        <div className="wf-plan" key={i}>
          <div className="wf-fields">
            <label>
              Plan name
              <input maxLength={60} value={plan.name} onChange={(e) => change(i, { name: e.target.value })} />
            </label>
            <label>
              Use for
              <select
                value={plan.use}
                onChange={(e) => change(i, { use: e.target.value as Template["use"] })}
              >
                {Object.entries(roles).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {dimensions.map(([k, label, min, max]) => (
              <label key={k}>
                {label}
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={plan[k] || ""}
                  onChange={(e) => change(i, { [k]: +e.target.value })}
                />
              </label>
            ))}
          </div>
          <button
            className="fl-link"
            onClick={() => update({ ...value, plans: plans.filter((_, j) => j !== i) })}
          >
            <Minus size={14} /> Remove from draft
          </button>
        </div>
      ))}
      <button
        className="fl-btn"
        disabled={plans.length >= 24}
        onClick={() =>
          update({
            ...value,
            plans: [
              ...plans,
              { name: "", use: "code", downKbps: 25000, upKbps: 5000, maxDevices: 3, durationMinutes: 1440 },
            ],
          })
        }
      >
        <Plus size={15} />
        Add Wi-Fi plan
      </button>
      <p>Rollback will stop if a newly created plan is linked to codes or sessions.</p>
    </fieldset>
  );
}

const label = (key: string) => key.replace(/([A-Z])/g, " $1").toLowerCase();
function planText(p: Plan | undefined, portal: PortalSettings) {
  return p
    ? [
        p.name,
        p.active ? "Active" : "Inactive",
        p.isFreePlan ? "Free" : "",
        p.id === portal.roomPlanId ? "Room" : "",
        p.downKbps + " ↓ / " + p.upKbps + " ↑ kbps",
        p.durationMinutes + " min",
        p.maxDevices + " devices",
      ]
        .filter(Boolean)
        .join(" · ")
    : "Absent";
}
export function WirelessReview({ wifi: { before, after } }: { wifi: Transition }) {
  const [compare, setCompare] = useState(false);
  const keys = (Object.keys(before.portal) as (keyof PortalSettings)[]).filter(
    (k) => before.portal[k] !== after.portal[k],
  );
  const index = (s: Snapshot) => new Map(s.plans.map((p) => [p.id, planText(p, s.portal)]));
  const old = index(before),
    next = index(after);
  const ids = Array.from(new Set([...old.keys(), ...next.keys()]));
  const display = (s: Snapshot, k: keyof PortalSettings) =>
    k === "roomPlanId"
      ? s.plans.find((p) => p.id === s.portal[k])?.name || "None"
      : String(s.portal[k] ?? "None");
  return (
    <div className="wf-review">
      <div>
        <b>Setting</b>
        <b>Before</b>
        <b>After</b>
      </div>
      {keys.map((k) => (
        <div key={k}>
          <strong>{label(k)}</strong>
          <span>{display(before, k)}</span>
          <span>{display(after, k)}</span>
        </div>
      ))}
      {ids
        .filter((id) => old.get(id) !== next.get(id))
        .map((id) => (
          <div key={id}>
            <strong>Plan</strong>
            <span>{old.get(id) ?? "Absent"}</span>
            <span>{next.get(id) ?? "Absent"}</span>
          </div>
        ))}
      <details onToggle={(e) => setCompare(e.currentTarget.open)}>
        <summary>Compare guest screens</summary>
        {compare && (
          <div className="wf-compare">
            <Sample {...before} />
            <Sample {...after} />
          </div>
        )}
      </details>
    </div>
  );
}
