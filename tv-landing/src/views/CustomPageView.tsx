import { t } from "../i18n";
import { useEffect, useState } from "react";

type PageRow = {
  id: string;
  title: string;
  slug: string;
  content: string;
  backgroundColor?: string | null;
  textColor?: string | null;
  isActive?: boolean;
};

type Props = {
  apiBase: string;
  slug: string;
};

export function CustomPageView({ apiBase, slug }: Props) {
  const [page, setPage] = useState<PageRow | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`${apiBase}/api/pages`);
        if (!r.ok) throw new Error("failed");
        const rows = (await r.json()) as PageRow[];
        const found = rows.find(
          (p) =>
            p.slug.toLowerCase() === slug.toLowerCase() && p.isActive !== false,
        );
        if (!cancelled) setPage(found ?? null);
      } catch {
        if (!cancelled) setPage(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiBase, slug]);

  if (page === undefined) {
    return (
      <div className="loading-screen">
        <p>{t("Loading…")}</p>
      </div>
    );
  }

  if (page === null) {
    return (
      <div className="loading-screen">
        <div style={{ textAlign: "center", maxWidth: 420, padding: 20 }}>
          <h1 style={{ fontSize: "1.25rem", marginBottom: 12 }}>{t("Page not found")}</h1>
          <p style={{ opacity: 0.85 }}>
            No active custom page with slug <code>{slug}</code>. Create it under CMS → Admin →
            Custom pages.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        margin: 0,
        padding: "48px 24px",
        boxSizing: "border-box",
        background: page.backgroundColor || "#f8fafc",
        color: page.textColor || "#0f172a",
        fontFamily: "system-ui, sans-serif",
      }}
    >
      <article style={{ maxWidth: "960px", margin: "0 auto" }}>
        <h1 style={{ fontSize: "clamp(1.5rem, 4vw, 2rem)", marginTop: 0 }}>
          {page.title}
        </h1>
        <div
          style={{
            marginTop: "24px",
            fontSize: "1.05rem",
            lineHeight: 1.65,
            whiteSpace: "pre-wrap",
          }}
        >
          {page.content}
        </div>
      </article>
    </div>
  );
}
