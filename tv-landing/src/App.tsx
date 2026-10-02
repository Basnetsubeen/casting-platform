import { useEffect, useState } from "react";
import type { GuestExperience } from "./types/guest";
import type { LandingPageData } from "./types/landing";
import { CustomPageView } from "./views/CustomPageView";
import { EnterpriseCastingView } from "./views/EnterpriseCastingView";
import { PairDeviceView } from "./views/PairDeviceView";
import { MenusView } from "./views/MenusView";
import { TvHomeView } from "./views/TvHomeView";
import { buildPairingUrl } from "./utils/pairUrl";
import { defaultApiBase } from "./utils/apiBase";
import "./app.css";

const API_BASE = import.meta.env.VITE_BACKEND_URL ?? defaultApiBase(4000);

function getSearchParams() {
  return new URLSearchParams(window.location.search);
}

type MenuApi = {
  id: string;
  name: string;
  description?: string | null;
  category: string;
  items: Array<{
    id: string;
    name: string;
    description?: string | null;
    price?: string | null;
  }>;
};

export function App() {
  const params = getSearchParams();
  const view = params.get("view");
  const customPageSlug = params.get("slug")?.trim() ?? "";
  const roomFromUrl = params.get("room") ?? "101";
  const codeFallback = params.get("code") ?? "0000";

  const codeFromQuery = params.get("code");
  const wantsPair =
    params.get("pair") === "1" ||
    params.get("pair") === "true" ||
    (codeFromQuery !== null && codeFromQuery !== "");

  const [landingPageData, setLandingPageData] =
    useState<LandingPageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(true);
  const [guestExperience, setGuestExperience] =
    useState<GuestExperience | null>(null);
  const [menusList, setMenusList] = useState<MenuApi[]>([]);
  const [menusLoading, setMenusLoading] = useState(false);

  useEffect(() => {
    const loadLandingPage = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/landing-page`);
        if (!res.ok) throw new Error("Failed to load landing page");
        const data = (await res.json()) as LandingPageData;
        setLandingPageData(data);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to load landing page",
        );
        console.error("Landing page error:", err);
      }
    };

    loadLandingPage();
    const interval = setInterval(loadLandingPage, 30000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (view === "tv") {
      setPairingLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      setPairingLoading(true);
      try {
        const res = await fetch(
          `${API_BASE}/api/rooms/${encodeURIComponent(roomFromUrl)}/pairing-code`,
        );
        const data = await res.json();
        if (!cancelled && res.ok && data.pairingCode) {
          setPairingCode(data.pairingCode);
        } else if (!cancelled) {
          setPairingCode(codeFallback);
        }
      } catch {
        if (!cancelled) setPairingCode(codeFallback);
      } finally {
        if (!cancelled) setPairingLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [roomFromUrl, view, codeFallback]);

  useEffect(() => {
    if (wantsPair) return;
    let cancelled = false;
    const loadGuest = async () => {
      try {
        const r = await fetch(
          `${API_BASE}/api/rooms/${encodeURIComponent(roomFromUrl)}/guest-experience`,
        );
        if (cancelled || !r.ok) return;
        setGuestExperience((await r.json()) as GuestExperience);
      } catch {
        if (!cancelled) setGuestExperience(null);
      }
    };
    loadGuest();
    const interval = setInterval(loadGuest, 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [roomFromUrl, wantsPair]);

  useEffect(() => {
    if (view !== "menus") return;
    let cancelled = false;
    const loadMenus = async () => {
      setMenusLoading(true);
      try {
        const r = await fetch(`${API_BASE}/api/menus`);
        if (!cancelled && r.ok) {
          setMenusList((await r.json()) as MenuApi[]);
        }
      } finally {
        if (!cancelled) setMenusLoading(false);
      }
    };
    loadMenus();
    const interval = setInterval(loadMenus, 60000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [view]);

  if (wantsPair) {
    return <PairDeviceView />;
  }

  if (view === "page") {
    if (!customPageSlug) {
      return (
        <div className="loading-screen">
          <div style={{ textAlign: "center", maxWidth: 440, padding: 20 }}>
            <h1 style={{ fontSize: "1.25rem", marginBottom: 12 }}>Custom page</h1>
            <p style={{ opacity: 0.85 }}>
              Add a slug to the URL, e.g.{" "}
              <code style={{ wordBreak: "break-all" }}>
                ?view=page&amp;slug=pillow-menu
              </code>
            </p>
          </div>
        </div>
      );
    }
    return <CustomPageView apiBase={API_BASE} slug={customPageSlug} />;
  }

  if (view === "menus") {
    if (error) {
      return (
        <div className="loading-screen">
          <div style={{ textAlign: "center", maxWidth: 420, padding: 20 }}>
            <h1 style={{ fontSize: "1.25rem", marginBottom: 12 }}>
              Could not load content
            </h1>
            <p style={{ opacity: 0.85 }}>{error}</p>
          </div>
        </div>
      );
    }
    if (!landingPageData) {
      return (
        <div className="loading-screen">
          <p>Loading menus…</p>
        </div>
      );
    }
    return (
      <MenusView
        landing={landingPageData}
        roomNumber={roomFromUrl}
        menus={menusList}
        loading={menusLoading}
      />
    );
  }

  if (view === "tv" && landingPageData) {
    return (
      <TvHomeView
        data={landingPageData}
        roomNumber={roomFromUrl}
        guestExperience={guestExperience}
      />
    );
  }

  if (error) {
    return (
      <div className="loading-screen">
        <div style={{ textAlign: "center", maxWidth: 420, padding: 20 }}>
          <h1 style={{ fontSize: "1.25rem", marginBottom: 12 }}>
            Could not load content
          </h1>
          <p style={{ opacity: 0.85 }}>{error}</p>
          <p style={{ fontSize: "0.85rem", marginTop: 16, opacity: 0.7 }}>
            Ensure the API is running at {API_BASE}
          </p>
        </div>
      </div>
    );
  }

  if (!landingPageData) {
    return (
      <div className="loading-screen">
        <div style={{ textAlign: "center" }}>
          <p>Loading guest experience…</p>
        </div>
      </div>
    );
  }

  const pairUrl = buildPairingUrl(
    landingPageData,
    roomFromUrl,
    pairingCode ?? "0000",
  );

  return (
    <EnterpriseCastingView
      data={landingPageData}
      roomNumber={roomFromUrl}
      pairingUrl={pairUrl}
      pairingLoading={pairingLoading}
      guestBanner={guestExperience?.personalizedWelcome ?? null}
    />
  );
}
