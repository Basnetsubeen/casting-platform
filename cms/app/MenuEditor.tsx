"use client";

import { useState } from "react";
import type { CSSProperties } from "react";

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

const inp: CSSProperties = {
  padding: "10px",
  border: "1px solid var(--line)",
  borderRadius: "6px",
    width: "100%",
};

export default function MenuEditor({
  backendUrl,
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

  const auth = { Authorization: `Bearer ${token}` };

  const createMenu = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const res = await fetch(`${backendUrl}/api/menus`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName.trim(),
          category: newCategory.trim() || "Restaurant",
          description: newDesc.trim() || undefined,
        }),
      });
      if (!res.ok) throw new Error("Failed to create menu");
      setNewName("");
      setNewDesc("");
      await onMenusUpdated();
    } catch (e) {
      console.error(e);
      alert("Could not create menu. Check admin token and API.");
    } finally {
      setCreating(false);
    }
  };

  const deleteMenu = async (id: string) => {
    if (!confirm("Delete this menu and all its items?")) return;
    const res = await fetch(`${backendUrl}/api/menus/${id}`, {
      method: "DELETE",
      headers: auth,
    });
    if (res.ok) await onMenusUpdated();
  };

  const addItem = async (menuId: string) => {
    const form = itemForms[menuId] ?? {
      name: "",
      price: "",
      description: "",
    };
    if (!form.name.trim()) return;
    const res = await fetch(`${backendUrl}/api/menus/${menuId}/items`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.name.trim(),
        price: form.price.trim() || undefined,
        description: form.description.trim() || undefined,
      }),
    });
    if (res.ok) {
      setItemForms((m) => ({
        ...m,
        [menuId]: { name: "", price: "", description: "" },
      }));
      await onMenusUpdated();
    }
  };

  // Switched-off menus and sold-out dishes stay here for staff but disappear from guest screens.
  const update = async (path: string, body: object) => {
    const res = await fetch(`${backendUrl}${path}`, {
      method: "PUT",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) await onMenusUpdated();
  };

  const deleteItem = async (itemId: string) => {
    if (!confirm("Remove this dish from the menu?")) return;
    const res = await fetch(`${backendUrl}/api/menus/items/${itemId}`, {
      method: "DELETE",
      headers: auth,
    });
    if (res.ok) await onMenusUpdated();
  };

  return (
    <div style={{ display: "grid", gap: "28px" }}>
      <p style={{ margin: 0, color: "var(--muted)", maxWidth: 720, lineHeight: 1.6 }}>
        Menus are stored in your database.{" "}
        <code style={{ background: "var(--line)", padding: "2px 6px", borderRadius: 4 }}>
          GET /api/menus
        </code>{" "}
        shows guests the menus that are switched on, without dishes marked sold out. Nothing is pre-filled until you add menus.
      </p>

      <section
        style={{
          background: "white",
          padding: "24px",
          borderRadius: "12px",
          boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
        }}
      >
        <h3 style={{ marginTop: 0 }}>Create menu</h3>
        <div
          style={{
            display: "grid",
            gap: "12px",
            gridTemplateColumns: "1fr 160px",
            alignItems: "end",
          }}
        >
          <label style={{ gridColumn: "1 / -1" }}>
            Menu name
            <input
              style={inp}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. In-room dining"
            />
          </label>
          <label>
            Category
            <input
              style={inp}
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              placeholder="Restaurant"
            />
          </label>
          <button
            type="button"
            onClick={createMenu}
            disabled={creating || !newName.trim()}
            style={{
              padding: "12px 20px",
              background: creating ? "var(--muted)" : "var(--accent)",
              color: "white",
              border: "none",
              borderRadius: "8px",
              fontWeight: 600,
              cursor: creating ? "default" : "pointer",
            }}
          >
            {creating ? "Saving…" : "Add menu"}
          </button>
          <label style={{ gridColumn: "1 / -1" }}>
            Description (optional)
            <input
              style={inp}
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Short description for staff"
            />
          </label>
        </div>
      </section>

      {menus.length === 0 ? (
        <p style={{ color: "var(--muted)" }}>
          No menus yet — create one above, then add dishes to each menu.
        </p>
      ) : (
        menus.map((menu) => (
          <section
            key={menu.id}
            style={{
              background: "white",
              padding: "24px",
              borderRadius: "12px",
              boxShadow: "0 2px 8px rgba(0,0,0,0.06)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: "16px",
                flexWrap: "wrap",
              }}
            >
              <div style={menu.isActive === false ? { opacity: 0.6 } : undefined}>
                <h3 style={{ margin: "0 0 6px 0" }}>
                  {menu.name}
                  {menu.isActive === false && <span style={{ marginLeft: 8, fontSize: 13, fontWeight: 500, color: "var(--muted)" }}>Hidden from guests</span>}
                </h3>
                <p style={{ margin: 0, color: "var(--muted)", fontSize: "14px" }}>
                  {menu.category}
                  {menu.description ? ` · ${menu.description}` : ""}
                </p>
              </div>
              <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={menu.isActive !== false}
                  onChange={(e) => void update(`/api/menus/${menu.id}`, { isActive: e.target.checked })}
                />
                <span>Show to guests</span>
              </label>
              <button
                type="button"
                onClick={() => deleteMenu(menu.id)}
                style={{
                  padding: "8px 14px",
                  background: "var(--danger-soft)",
                  color: "var(--danger)",
                  border: "1px solid var(--danger-soft)",
                  borderRadius: "8px",
                  cursor: "pointer",
                  fontSize: "13px",
                }}
              >
                Delete menu
              </button>
              </div>
            </div>

            <h4 style={{ margin: "20px 0 12px", fontSize: "15px" }}>Dishes</h4>
            {menu.items?.length ? (
              <ul style={{ margin: "0 0 16px", paddingLeft: "18px", color: "var(--ink-soft)" }}>
                {menu.items.map((it) => (
                  <li key={it.id} style={{ marginBottom: "8px", opacity: it.isAvailable === false ? 0.6 : 1 }}>
                    <strong>{it.name}</strong>
                    {it.isAvailable === false && <span style={{ color: "var(--muted)" }}> · Sold out</span>}
                    {it.price ? (
                      <span style={{ color: "var(--accent)" }}> · {it.price}</span>
                    ) : null}
                    {it.description ? (
                      <span style={{ color: "var(--muted)" }}> — {it.description}</span>
                    ) : null}{" "}
                    <button
                      type="button"
                      className="btn"
                      aria-label={it.isAvailable === false ? `Mark ${it.name} available` : `Mark ${it.name} sold out`}
                      onClick={() => void update(`/api/menus/items/${it.id}`, { isAvailable: it.isAvailable === false })}
                      style={{ marginLeft: 8, height: 24, padding: "0 8px", fontSize: 12, fontWeight: 500 }}
                    >
                      {it.isAvailable === false ? "Available again" : "Sold out"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      aria-label={`Remove ${it.name}`}
                      onClick={() => deleteItem(it.id)}
                      style={{ marginLeft: 8, height: 24, padding: "0 8px", fontSize: 12, fontWeight: 500 }}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p style={{ color: "var(--muted)", fontSize: "14px" }}>No dishes yet.</p>
            )}

            <div
              style={{
                display: "grid",
                gap: "10px",
                gridTemplateColumns: "1fr 120px",
                alignItems: "end",
                marginTop: "12px",
                paddingTop: "16px",
                borderTop: "1px solid var(--line)",
              }}
            >
              <label style={{ gridColumn: "1 / -1" }}>
                Dish name
                <input
                  style={inp}
                  value={itemForms[menu.id]?.name ?? ""}
                  onChange={(e) =>
                    setItemForms((m) => ({
                      ...m,
                      [menu.id]: {
                        name: e.target.value,
                        price: m[menu.id]?.price ?? "",
                        description: m[menu.id]?.description ?? "",
                      },
                    }))
                  }
                  placeholder="e.g. Club sandwich"
                />
              </label>
              <label>
                Price
                <input
                  style={inp}
                  value={itemForms[menu.id]?.price ?? ""}
                  onChange={(e) =>
                    setItemForms((m) => ({
                      ...m,
                      [menu.id]: {
                        name: m[menu.id]?.name ?? "",
                        price: e.target.value,
                        description: m[menu.id]?.description ?? "",
                      },
                    }))
                  }
                  placeholder="$18"
                />
              </label>
              <button
                type="button"
                onClick={() => addItem(menu.id)}
                style={{
                  padding: "10px 16px",
                  background: "var(--accent)",
                  color: "white",
                  border: "none",
                  borderRadius: "8px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Add dish
              </button>
              <label style={{ gridColumn: "1 / -1" }}>
                Description (optional)
                <input
                  style={inp}
                  value={itemForms[menu.id]?.description ?? ""}
                  onChange={(e) =>
                    setItemForms((m) => ({
                      ...m,
                      [menu.id]: {
                        name: m[menu.id]?.name ?? "",
                        price: m[menu.id]?.price ?? "",
                        description: e.target.value,
                      },
                    }))
                  }
                />
              </label>
            </div>
          </section>
        ))
      )}
    </div>
  );
}
