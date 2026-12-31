"use client";

import { useState } from "react";
import { usePoll } from "./components/console/bits";
import { money } from "./components/wifi/shared";
import { Panel, Table, Text } from "./components/gateway/kit";
import { revision } from "./hooks/useCmsData";
import { api } from "./lib/api";

type MenuItem = {
  updatedAt:string;
  id: string;
  name: string;
  description?: string | null;
  price?: string | null;
  priceCents?: number | null;
  tillCode?: string | null;
  imageUrl?: string | null;
  sortOrder: number;
  isAvailable?: boolean;
};

export type HotelMenu = {
  updatedAt:string;
  id: string;
  name: string;
  description?: string | null;
  category: string;
  sortOrder: number;
  isActive?: boolean;
  ordering?: boolean;
  minibar?: boolean;
  opensAt?: number | null;
  closesAt?: number | null;
  readyMinutes?: number;
  items: MenuItem[];
};

type Props = {
  backendUrl: string;
  token: string;
  menus: HotelMenu[];
  onMenusUpdated: () => void | Promise<void>;
};

export default function MenuEditor({
  token,
  menus,
  onMenusUpdated,
}: Props) {
  const [editing,setEditing]=useState<HotelMenu|null>(null);
  const [dish,setDish]=useState<{menuId:string;item:MenuItem}|null>(null);
  const [savingDish,setSavingDish]=useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] = useState("Restaurant");
  const [newDesc, setNewDesc] = useState("");
  const [itemForms, setItemForms] = useState<
    Record<string, { name: string; price: string; description: string }>
  >({});

  const [error, setError] = useState<string | null>(null);
  const currency = usePoll<{ currency: string }>("/api/menus/currency", 300_000)?.currency;

  /** Runs one change and reloads; on failure shows the server's own message instead of doing nothing. */
  const run = async (method: string, path: string, body?: unknown): Promise<boolean> => {
    setError(null);
    try {
      await api(token, path, { method, body });
      await onMenusUpdated();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
      // Show the current state too, e.g. drop an item someone deleted in another tab.
      void Promise.resolve(onMenusUpdated()).catch(() => undefined);
      return false;
    }
  };

  const editMenu = (row:HotelMenu|null) => {
    setEditing(row);
    setNewName(row?.name ?? "");
    setNewCategory(row?.category ?? "Restaurant");
    setNewDesc(row?.description ?? "");
    setError(null);
  };
  const createMenu = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    const ok = await run(editing?"PUT":"POST", editing?"/api/menus/"+editing.id+revision(editing):"/api/menus", {
      name: newName.trim(),
      category: newCategory.trim() || "Restaurant",
      description: newDesc.trim(),
    });
    if (ok) editMenu(null);
    setCreating(false);
  };

  const deleteMenu = async (row:HotelMenu) => {
    if (!confirm("Delete this menu and all its items?")) return;
    if(await run("DELETE", "/api/menus/"+row.id+revision(row))) {
      if(editing?.id===row.id) editMenu(null);
      if(dish?.menuId===row.id) setDish(null);
    }
  };

  const editItem = (menuId:string,item?:MenuItem) => {
    setDish(item?{menuId,item}:null);
    setError(null);
    setItemForms(m=>({...m,[menuId]:{name:item?.name??"",description:item?.description??"",price:item?.price??""}}));
  };
  const addItem = async (menuId: string) => {
    const form = itemForms[menuId] ?? { name: "", price: "", description: "" };
    if (!form.name.trim()) return;
    const original=dish?.menuId===menuId?dish.item:null;
    setSavingDish(true);
    const ok = await run(original?"PUT":"POST", original?"/api/menus/items/"+original.id+revision(original):`/api/menus/${menuId}/items`, {
      name: form.name.trim(),
      price: form.price.trim(),
      description: form.description.trim(),
    });
    setSavingDish(false);
    if(ok && original) setDish(null);
    if (ok) setItemForms((m) => ({ ...m, [menuId]: { name: "", price: "", description: "" } }));
  };

  // Switched-off menus and sold-out dishes stay here for staff but disappear from guest screens.
  const update = (path: string, body: object) => run("PUT", path, body);

  const deleteItem = async (menuId:string,item:MenuItem) => {
    if (!confirm("Remove this dish from the menu?")) return;
    if(await run("DELETE", "/api/menus/items/"+item.id+revision(item)) && dish?.item.id===item.id) editItem(menuId);
  };

  const form = (id: string) => itemForms[id] ?? { name: "", price: "", description: "" };
  const type = (id: string, patch: Partial<ReturnType<typeof form>>) => setItemForms((m) => ({ ...m, [id]: { ...form(id), ...patch } }));

  return <>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <Panel title={editing?"Edit menu":"New menu"} note="Guests see it on the TV, the room iPad and the Wi-Fi page.">
      <form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void createMenu(); }}>
        <div className="form-grid">
          <Text label="Name" value={newName} onChange={setNewName} placeholder="In-room dining" />
          <Text label="Category" value={newCategory} onChange={setNewCategory} placeholder="Restaurant" />
          <Text label="Description (optional)" wide value={newDesc} onChange={setNewDesc} />
        </div>
        <div className="cx-actions"><span className="cx-grow" />{editing && <button type="button" className="btn" disabled={creating} onClick={()=>editMenu(null)}>Cancel</button>}<button className="btn btn-primary" disabled={creating || !newName.trim()}>{creating ? "Saving…" : editing ? "Save menu":"Add menu"}</button></div>
      </form>
    </Panel>
    {!menus.length && <Panel title="Menus"><div className="empty">No menus yet. Add one above, then add its dishes.</div></Panel>}
    {menus.map((menu) => <Panel key={menu.id} title={menu.name} note={menu.category + (menu.description ? " · " + menu.description : "")}
      action={<div className="cx-buttons">
        <button type="button" className="btn btn-sm" disabled={creating} onClick={()=>editMenu(menu)}>Edit menu</button>
        <label className="toggle"><input type="checkbox" checked={menu.isActive !== false} onChange={(e) => void update(`/api/menus/${menu.id}`+revision(menu), { isActive: e.target.checked })} /><span>Show to guests</span></label>
        <button type="button" className="btn btn-sm btn-danger" onClick={() => deleteMenu(menu)}>Delete menu</button></div>}>
      <Table head={["Dish", "Description", "Price", ...(menu.ordering ? ["Till code"] : []), "State", ""]} empty="No dishes yet.">
        {(menu.items ?? []).map((it) => { const out = it.isAvailable === false; return <tr key={it.id} className={out ? "cx-off" : undefined} style={{ cursor: "default" }}>
          <td><strong>{it.name}</strong></td><td style={{ whiteSpace: "normal" }}>{it.description || "—"}</td><td>{menu.ordering || menu.minibar ? <Price key={JSON.stringify([it.priceCents, it.price])} item={it} currency={currency} onSave={(body) => update(`/api/menus/items/${it.id}` + revision(it), body)} /> : it.price || "—"}</td>{menu.ordering && <td><TillCode key={it.tillCode} item={it} onSave={(tillCode) => update(`/api/menus/items/${it.id}` + revision(it), { tillCode })} /></td>}<td><span className={"status " + (out ? "status-degraded" : "status-online")}>{out ? "Sold out" : "Available"}</span></td>
          <td><div className="cx-buttons"><button type="button" className="btn btn-sm" aria-label={out ? `Mark ${it.name} available` : `Mark ${it.name} sold out`} onClick={() => void update(`/api/menus/items/${it.id}`+revision(it), { isAvailable: out })}>{out ? "Available again" : "Sold out"}</button>
            <button type="button" className="btn btn-sm" disabled={savingDish || (!!dish && dish.menuId!==menu.id)} aria-label={`Edit ${it.name}`} onClick={()=>editItem(menu.id,it)}>Edit dish</button>
            <button type="button" className="btn btn-sm btn-danger" aria-label={`Remove ${it.name}`} onClick={() => deleteItem(menu.id,it)}>Remove</button></div></td></tr>; })}
      </Table>
      <Ordering key={[menu.ordering, menu.minibar, menu.opensAt, menu.closesAt, menu.readyMinutes].join()} menu={menu} unpriced={menu.items.filter((i) => i.priceCents == null).length} onSave={(body) => update(`/api/menus/${menu.id}` + revision(menu), body)} />
      <form className="cx-sub cx-add" onSubmit={(e) => { e.preventDefault(); void addItem(menu.id); }}>
        <Text label={dish?.menuId===menu.id?"Dish name":"New dish"} value={form(menu.id).name} onChange={(name) => type(menu.id, { name })} placeholder="Club sandwich" />
        <Text label="Description" value={form(menu.id).description} onChange={(description) => type(menu.id, { description })} />
        <Text label="Price" value={form(menu.id).price} onChange={(price) => type(menu.id, { price })} placeholder="$18" />
        {dish?.menuId===menu.id && <button type="button" className="btn" disabled={savingDish} onClick={()=>editItem(menu.id)}>Cancel</button>}
        <button className="btn" disabled={savingDish||!form(menu.id).name.trim()}>{dish?.menuId===menu.id?"Save dish":"Add dish"}</button>
      </form>
    </Panel>)}
  </>;
}

const clock = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
const minute = (v: string) => { const [h, m] = v.split(":").map(Number); return (h || 0) * 60 + (m || 0); };

/** The price guests pay. What was typed before as text is offered as a start, never used without saving. */
function Price({ item, currency, onSave }: { item: MenuItem; currency?: string; onSave: (body: object) => Promise<boolean> }) {
  const was = item.priceCents != null ? (item.priceCents / 100).toFixed(2) : "", [value, setValue] = useState(was || (/\d+([.,]\d{1,2})?/.exec(item.price ?? "")?.[0].replace(",", ".") ?? ""));
  const amount = value.trim().replace(",", ".");
  const cents = amount ? Math.round(Number(amount) * 100) : null;
  const ok = cents === null || (/^\d+(\.\d{1,2})?$/.test(amount) && cents <= 10_000_000);
  const [saving, setSaving] = useState(false);
  const changed = cents !== (item.priceCents ?? null);
  return <form className="cx-buttons" onSubmit={async e => {
    e.preventDefault();
    if (!currency || !ok || !changed || saving) return;
    setSaving(true);
    try {
      // Clear the display price too, otherwise the next load suggests it again.
      await onSave({ priceCents: cents, price: cents === null ? "" : money(cents, currency) });
    } finally { setSaving(false); }
  }}>
    <input className="input" style={{ width: 92 }} inputMode="decimal" aria-label={`Price of ${item.name}` + (currency ? ` in ${currency}` : "")}
      disabled={saving} aria-invalid={!ok} value={value} onChange={e => setValue(e.target.value)} />
    {!ok && <small role="alert">Enter a price from 0 to 100,000 with up to two decimal places.</small>}
    {ok && changed && <button className="btn btn-sm btn-primary" disabled={saving || !currency}
      aria-label={`${cents === null ? "Clear" : "Save"} price for ${item.name}`}>{cents === null ? "Clear price" : "Save price"}</button>}
  </form>;
}

/** The number the hotel's till knows this dish by. Only needed when a till is connected. */
function TillCode({ item, onSave }: { item: MenuItem; onSave: (code: string) => Promise<boolean> }) {
  const was = item.tillCode ?? "", [value, setValue] = useState(was);
  return <form className="cx-buttons" onSubmit={(e) => { e.preventDefault(); void onSave(value.trim()); }}>
    <input className="input" style={{ width: 92 }} maxLength={40} aria-label={`Till code of ${item.name}`} value={value} onChange={(e) => setValue(e.target.value)} />
    {value.trim() !== was && <button className="btn btn-sm btn-primary">Save code</button>}</form>;
}

function Ordering({ menu, unpriced, onSave }: { menu: HotelMenu; unpriced: number; onSave: (body: object) => Promise<boolean> }) {
  const [v, setV] = useState({ minibar: !!menu.minibar, ordering: !!menu.ordering, hours: menu.opensAt != null && menu.closesAt != null, opensAt: menu.opensAt ?? 420, closesAt: menu.closesAt ?? 1320, readyMinutes: menu.readyMinutes ?? 30 });
  const next = { minibar: v.minibar, ordering: v.ordering && !v.minibar, opensAt: v.hours ? v.opensAt : null, closesAt: v.hours ? v.closesAt : null, readyMinutes: v.readyMinutes };
  const same = next.minibar === !!menu.minibar && next.ordering === !!menu.ordering && next.opensAt === (menu.opensAt ?? null) && next.closesAt === (menu.closesAt ?? null) && next.readyMinutes === (menu.readyMinutes ?? 30);
  return <form className="cx-sub cx-pad" onSubmit={(e) => { e.preventDefault(); void onSave(next); }}>
    <label className="cx-tick"><input type="checkbox" checked={v.minibar} onChange={(e) => setV({ ...v, minibar: e.target.checked })} /><span>This is the minibar<small className="cx-hint">Guests add what they took on the TV or iPad. It goes on the room bill at once, and housekeeping sees what to refill.</small></span></label>
    {!v.minibar && <label className="cx-tick"><input type="checkbox" checked={v.ordering} onChange={(e) => setV({ ...v, ordering: e.target.checked })} /><span>Guests can order from this menu<small className="cx-hint">On the room’s TV and iPad. Orders appear under Room orders and go on the room bill when they are delivered.</small></span></label>}
    {v.ordering && !v.minibar && <><div className="form-grid">
      <label className="field"><span>Ready in (minutes)</span><input className="input" type="number" min={5} max={240} value={v.readyMinutes} onChange={(e) => setV({ ...v, readyMinutes: Number(e.target.value) })} /></label>
      <label className="cx-tick"><input type="checkbox" checked={v.hours} onChange={(e) => setV({ ...v, hours: e.target.checked })} /><span>Only at certain hours</span></label>
      {v.hours && <><label className="field"><span>From</span><input className="input" type="time" value={clock(v.opensAt)} onChange={(e) => setV({ ...v, opensAt: minute(e.target.value) })} /></label><label className="field"><span>To</span><input className="input" type="time" value={clock(v.closesAt)} onChange={(e) => setV({ ...v, closesAt: minute(e.target.value) })} /></label></>}</div>
      {menu.ordering && unpriced > 0 && <p className="cx-hint">{unpriced} {unpriced === 1 ? "dish has" : "dishes have"} no saved price yet, so guests can see {unpriced === 1 ? "it" : "them"} but not order.</p>}</>}
    {!same && <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary">Save ordering</button></div>}</form>;
}
