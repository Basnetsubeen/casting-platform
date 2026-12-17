import { useEffect, useState } from "react";
import type { PortalConfig } from "./PortalView";
import { RichDescription } from "../components/RichDescription";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";

type Menu = {
  id: string;
  name: string;
  description?: string | null;
  isActive?: boolean;
  items: { id: string; name: string; description?: string | null; price?: string | null; isAvailable?: boolean }[];
};
type Page = { id: string; title: string; content: string; isActive?: boolean };

async function getList<T>(apiBase: string, path: string): Promise<T[]> {
  try {
    const r = await fetchWithTimeout(`${apiBase}${path}`, undefined, 10_000);
    return r.ok ? ((await r.json()) as T[]) : [];
  } catch {
    return []; // extras only: the guest is online either way
  }
}

/** What the "You're online" page offers next: casting to the room TV, menus, and the hotel's info pages. */
export function PortalWelcome({ apiBase, cast, showMenus, showPages, labels, preview }: { labels: PortalConfig; preview: boolean; apiBase: string; cast: boolean; showMenus: boolean; showPages: boolean }) {
  const [menus, setMenus] = useState<Menu[]>([]);
  const [pages, setPages] = useState<Page[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (showMenus) void getList<Menu>(apiBase, "/api/menus").then((m) => !cancelled && setMenus(m));
    if (showPages) void getList<Page>(apiBase, "/api/pages").then((p) => !cancelled && setPages(p));
    return () => {
      cancelled = true;
    };
  }, [apiBase, showMenus, showPages]);

  const liveMenus = showMenus
    ? menus
        .filter((m) => m.isActive !== false)
        .map((m) => ({ ...m, items: m.items.filter((i) => i.isAvailable !== false) }))
        .filter((m) => m.items.length > 0)
    : [];
  const livePages = showPages ? pages.filter((p) => p.isActive !== false && p.content.trim()) : [];

  if (!cast && liveMenus.length === 0 && livePages.length === 0) return null;

  return (
    <div className="portal-welcome-extras">
      {cast && (
        <a className="portal-cast" href={preview ? undefined : "/?pair=1"} aria-disabled={preview}>
          <span className="portal-cast-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 8V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6" />
              <path d="M3 12a9 9 0 0 1 9 9M3 16a5 5 0 0 1 5 5" />
              <circle cx="3.5" cy="20.5" r="0.5" fill="currentColor" />
            </svg>
          </span>
          <span>
            <span className="portal-cast-title">{labels.castHeading ?? "Cast to your room TV"}</span>
            <span className="portal-cast-note">{labels.castNote ?? "Watch your own shows on the big screen"}</span>
          </span>
          <span className="portal-cast-arrow" aria-hidden="true">›</span>
        </a>
      )}

      {liveMenus.length > 0 && (
        <section className="portal-extras-group" aria-label="Menus">
          <h2 className="portal-extras-heading">{labels.menusHeading ?? "Menus"}</h2>
          {liveMenus.map((m) => (
            <details key={m.id} className="portal-fold">
              <summary>
                <span>{m.name}</span>
                {m.description && <span className="portal-fold-note">{m.description}</span>}
              </summary>
              <ul className="portal-menu-items">
                {m.items.map((i) => (
                  <li key={i.id}>
                    <span className="portal-menu-name">{i.name}</span>
                    {i.price && <span className="portal-menu-price">{i.price}</span>}
                    {i.description && <span className="portal-menu-desc">{i.description}</span>}
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </section>
      )}

      {livePages.length > 0 && (
        <section className="portal-extras-group" aria-label="Hotel information">
          <h2 className="portal-extras-heading">{labels.pagesHeading ?? "Hotel information"}</h2>
          {livePages.map((p) => (
            <details key={p.id} className="portal-fold">
              <summary>
                <span>{p.title}</span>
              </summary>
              <p className="portal-page-text">
                <RichDescription text={p.content} />
              </p>
            </details>
          ))}
        </section>
      )}
    </div>
  );
}
