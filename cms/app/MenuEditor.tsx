"use client";

import { useState } from "react";
import { Panel, Table, Text } from "./components/gateway/kit";
import { api } from "./lib/api";

type MenuItem = {
  id: string;
  name: string;
  description?: string | null;
  price?: string | null;
  imageUrl?: string | null;
  sortOrder: number;
  isAvailable?: boolean;
};

type HotelMenu = {
  id: string;
  name: string;
  description?: string | null;
  category: string;
  sortOrder: number;
  isActive?: boolean;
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
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] = useState("Restaurant");
  const [newDesc, setNewDesc] = useState("");
  const [itemForms, setItemForms] = useState<
    Record<string, { name: string; price: string; description: string }>
  >({});

  const [error, setError] = useState<string | null>(null);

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

  const createMenu = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    const ok = await run("POST", "/api/menus", {
      name: newName.trim(),
      category: newCategory.trim() || "Restaurant",
      description: newDesc.trim() || undefined,
    });
    if (ok) {
      setNewName("");
      setNewDesc("");
    }
    setCreating(false);
  };

  const deleteMenu = async (id: string) => {
    if (!confirm("Delete this menu and all its items?")) return;
    await run("DELETE", `/api/menus/${id}`);
  };

  const addItem = async (menuId: string) => {
    const form = itemForms[menuId] ?? { name: "", price: "", description: "" };
    if (!form.name.trim()) return;
    const ok = await run("POST", `/api/menus/${menuId}/items`, {
      name: form.name.trim(),
      price: form.price.trim() || undefined,
      description: form.description.trim() || undefined,
    });
    if (ok) setItemForms((m) => ({ ...m, [menuId]: { name: "", price: "", description: "" } }));
  };

  // Switched-off menus and sold-out dishes stay here for staff but disappear from guest screens.
  const update = (path: string, body: object) => run("PUT", path, body);

  const deleteItem = async (itemId: string) => {
    if (!confirm("Remove this dish from the menu?")) return;
    await run("DELETE", `/api/menus/items/${itemId}`);
  };

  const form = (id: string) => itemForms[id] ?? { name: "", price: "", description: "" };
  const type = (id: string, patch: Partial<ReturnType<typeof form>>) => setItemForms((m) => ({ ...m, [id]: { ...form(id), ...patch } }));

  return <>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    <Panel title="New menu" note="Guests see it on the TV, the room iPad and the Wi-Fi page.">
      <form className="cx-pad" onSubmit={(e) => { e.preventDefault(); void createMenu(); }}>
        <div className="form-grid">
          <Text label="Name" value={newName} onChange={setNewName} placeholder="In-room dining" />
          <Text label="Category" value={newCategory} onChange={setNewCategory} placeholder="Restaurant" />
          <Text label="Description (optional)" wide value={newDesc} onChange={setNewDesc} />
        </div>
        <div className="cx-actions"><span className="cx-grow" /><button className="btn btn-primary" disabled={creating || !newName.trim()}>{creating ? "Adding…" : "Add menu"}</button></div>
      </form>
    </Panel>
    {!menus.length && <Panel title="Menus"><div className="empty">No menus yet. Add one above, then add its dishes.</div></Panel>}
    {menus.map((menu) => <Panel key={menu.id} title={menu.name} note={menu.category + (menu.description ? " · " + menu.description : "")}
      action={<div className="cx-buttons">
        <label className="toggle"><input type="checkbox" checked={menu.isActive !== false} onChange={(e) => void update(`/api/menus/${menu.id}`, { isActive: e.target.checked })} /><span>Show to guests</span></label>
        <button type="button" className="btn btn-sm btn-danger" onClick={() => deleteMenu(menu.id)}>Delete menu</button></div>}>
      <Table head={["Dish", "Description", "Price", "State", ""]} empty="No dishes yet.">
        {(menu.items ?? []).map((it) => { const out = it.isAvailable === false; return <tr key={it.id} className={out ? "cx-off" : undefined} style={{ cursor: "default" }}>
          <td><strong>{it.name}</strong></td><td style={{ whiteSpace: "normal" }}>{it.description || "—"}</td><td>{it.price || "—"}</td><td><span className={"status " + (out ? "status-degraded" : "status-online")}>{out ? "Sold out" : "Available"}</span></td>
          <td><div className="cx-buttons"><button type="button" className="btn btn-sm" aria-label={out ? `Mark ${it.name} available` : `Mark ${it.name} sold out`} onClick={() => void update(`/api/menus/items/${it.id}`, { isAvailable: out })}>{out ? "Available again" : "Sold out"}</button>
            <button type="button" className="btn btn-sm btn-danger" aria-label={`Remove ${it.name}`} onClick={() => deleteItem(it.id)}>Remove</button></div></td></tr>; })}
      </Table>
      <form className="cx-sub cx-add" onSubmit={(e) => { e.preventDefault(); void addItem(menu.id); }}>
        <Text label="New dish" value={form(menu.id).name} onChange={(name) => type(menu.id, { name })} placeholder="Club sandwich" />
        <Text label="Description" value={form(menu.id).description} onChange={(description) => type(menu.id, { description })} />
        <Text label="Price" value={form(menu.id).price} onChange={(price) => type(menu.id, { price })} placeholder="$18" />
        <button className="btn" disabled={!form(menu.id).name.trim()}>Add dish</button>
      </form>
    </Panel>)}
  </>;
}
