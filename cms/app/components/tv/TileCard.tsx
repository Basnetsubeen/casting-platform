"use client";

import { ICONS, TYPE_LABEL, move, type ContentLists, type PickItem, type Tile } from "./types";

type Props = {
  tile: Tile;
  index: number;
  count: number;
  content: ContentLists;
  warnings: string[];
  onChange: (t: Tile) => void;
  onMove: (d: number) => void;
  onRemove: () => void;
};

/** One tile of the class: label, icon, highlight, its items (or Wi-Fi details), and Up/Down/Remove. */
export default function TileCard({ tile, index, count, content, warnings, onChange, onMove, onRemove }: Props) {
  const set = (p: Partial<Tile>) => onChange({ ...tile, ...p });
  const n = index + 1;
  const pool: PickItem[] | null = tile.type === "cast" || tile.type === "wifi" || tile.type === "weather" || tile.type === "iptv" || tile.type === "guest-services" || tile.type === "films" || tile.type === "phone" ? null : content[tile.type];
  const name = (id: string) => pool?.find((i) => i.id === id);

  return (
    <fieldset style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12, display: "grid", gap: 10, margin: 0, background: "var(--surface)" }}>
      <legend style={{ fontSize: 13, fontWeight: 600, padding: "0 4px" }}>{n}. {TYPE_LABEL[tile.type]} tile</legend>
      {warnings.map((w) => <p key={w} className="notice notice-error" role="status" style={{ margin: 0 }}>{w}</p>)}
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr auto", gap: 10, alignItems: "end" }}>
        <label className="field">
          <span>Label</span>
          <input className="input" value={tile.label} maxLength={24} onChange={(e) => set({ label: e.target.value })} />
        </label>
        <label className="field">
          <span>Icon</span>
          <select className="select" value={tile.icon} onChange={(e) => set({ icon: e.target.value })}>
            {!(ICONS as readonly string[]).includes(tile.icon) && <option value={tile.icon}>{tile.icon}</option>}
            {ICONS.map((i) => <option key={i} value={i}>{i}</option>)}
          </select>
        </label>
        <label className="toggle" style={{ paddingBottom: 6 }}>
          <input type="checkbox" checked={!!tile.highlight} onChange={(e) => set({ highlight: e.target.checked })} />
          <span>Highlight</span>
        </label>
      </div>

      {tile.type === "wifi" && (
        <div className="form-grid">
          <label className="field">
            <span>Network name</span>
            <input className="input" value={tile.wifi?.networkName ?? ""} maxLength={60} onChange={(e) => set({ wifi: { ...tile.wifi, networkName: e.target.value } })} />
          </label>
          <label className="field">
            <span>Note</span>
            <input className="input" value={tile.wifi?.note ?? ""} maxLength={200} onChange={(e) => set({ wifi: { networkName: tile.wifi?.networkName ?? "", ...(e.target.value && { note: e.target.value }) } })} />
          </label>
        </div>
      )}

      {tile.type === "page" && pool && (
        <label className="field">
          <span>Page</span>
          <select className="select" value={Array.isArray(tile.items) ? tile.items[0] ?? "" : ""} onChange={(e) => set({ items: [e.target.value] })}>
            {Array.isArray(tile.items) && tile.items[0] && !name(tile.items[0]) && <option value={tile.items[0]}>(removed page)</option>}
            {pool.map((p) => <option key={p.id} value={p.id}>{p.name}{p.hidden ? " (hidden)" : ""}</option>)}
          </select>
        </label>
      )}

      {tile.type !== "page" && pool && (
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 6 }}>
          <legend style={{ fontSize: 14, fontWeight: 500, marginBottom: 6 }}>Items</legend>
          <label className="toggle">
            <input type="radio" name={`items-${tile.id}`} checked={tile.items === "all"} onChange={() => set({ items: "all" })} />
            <span>All active</span>
          </label>
          <label className="toggle">
            <input type="radio" name={`items-${tile.id}`} checked={tile.items !== "all"} onChange={() => set({ items: [] })} />
            <span>Only the items ticked below</span>
          </label>
          {Array.isArray(tile.items) && (
            <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 4 }}>
              {tile.items.map((id, i, picked) => {
                const item = name(id);
                const label = item ? `${item.name}${item.hidden ? " (hidden)" : ""}` : "(hidden or removed item)";
                return (
                  <li key={id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <label className="toggle" style={{ flex: 1 }}>
                      <input type="checkbox" checked onChange={() => set({ items: picked.filter((x) => x !== id) })} />
                      <span>{label}</span>
                    </label>
                    <button type="button" className="btn btn-sm" aria-label={`Move ${label} up`} disabled={i === 0} onClick={() => set({ items: move(picked, i, -1) })}>Up</button>
                    <button type="button" className="btn btn-sm" aria-label={`Move ${label} down`} disabled={i === picked.length - 1} onClick={() => set({ items: move(picked, i, 1) })}>Down</button>
                  </li>
                );
              })}
              {pool.filter((p) => !(tile.items as string[]).includes(p.id)).map((p) => (
                <li key={p.id}>
                  <label className="toggle">
                    <input type="checkbox" checked={false} disabled={tile.items.length >= 100} onChange={() => set({ items: [...(tile.items as string[]), p.id] })} />
                    <span>{p.name}{p.hidden ? " (hidden)" : ""}</span>
                  </label>
                </li>
              ))}
              {pool.length === 0 && <li className="muted" style={{ fontSize: 13 }}>Nothing to pick yet.</li>}
            </ul>
          )}
        </fieldset>
      )}

      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button type="button" className="btn btn-sm" aria-label={`Move tile ${n} up`} disabled={index === 0} onClick={() => onMove(-1)}>Up</button>
        <button type="button" className="btn btn-sm" aria-label={`Move tile ${n} down`} disabled={index === count - 1} onClick={() => onMove(1)}>Down</button>
        <button type="button" className="btn btn-sm btn-danger" aria-label={`Remove tile ${n}`} onClick={onRemove}>Remove</button>
      </div>
    </fieldset>
  );
}
