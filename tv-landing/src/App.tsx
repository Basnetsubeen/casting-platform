import { setGuest, setHotel, setPreview, t, useLanguage } from "./i18n";
import { useEffect, useState, type ReactElement } from "react";
import type { GuestExperience } from "./types/guest";
import type { LandingPageData } from "./types/landing";
import { CustomPageView } from "./views/CustomPageView";
import { EnterpriseCastingView } from "./views/EnterpriseCastingView";
import { PairDeviceView } from "./views/PairDeviceView";
import { MenusView } from "./views/MenusView";
import { EventsView, GalleryView, ServicesView, WifiView } from "./views/TileListView";
import { WeatherView } from "./views/WeatherView";
import { VideosView } from "./views/VideosView";
import { FilmsView } from "./views/FilmsView";
import { PhoneCallsView } from "./guest/PhoneCallsView";
import { MusicView } from "./views/MusicView";
import { DocumentsView } from "./views/DocumentsView";
import { IptvView } from "./views/IptvView";
import type { LocalInfo } from "./types/localInfo";
import { TvHomeView } from "./views/TvHomeView";
import { buildPairingUrl } from "./utils/pairUrl";
import { API_BASE } from "./utils/apiBase";
import { fetchWithTimeout } from "./utils/fetchWithTimeout";
import type { TvHome } from "./types/tvHome";
import { useLiveData } from "./utils/useLiveData";
import { MeetingRoomView, type MeetingRoom } from "./views/MeetingRoomView";
import { SetupTvView } from "./guest/SetupTvView";
import { getToken, needsSetup, roomFetch } from "./guest/roomTv";
import { useRoomState } from "./guest/useRoomState";
import { entryFor } from "./utils/entry";
import { StayGreeting } from "./guest/StayGreeting";
import { RoomOverlay } from "./guest/RoomOverlay";
import { GuestServicesView } from "./guest/GuestServicesView";
// Fonts ship with the app: TVs must look right without internet, and guests' phones can't reach Google before Wi-Fi sign-in.
import "@fontsource/dm-sans/latin-400.css";
import "@fontsource/dm-sans/latin-500.css";
import "@fontsource/newsreader/latin-400.css";
import "@fontsource/newsreader/latin-500.css";
import "./app.css";
import "./polish.css";

/** GET JSON from the API; throws on a network error, a timeout or a non-2xx answer, so useLiveData retries. */
async function getJson<T>(path: string, asRoomTv = false): Promise<T> {
  const res = asRoomTv ? await roomFetch(path, { redirect:"error" }) : await fetchWithTimeout(`${API_BASE}${path}`, { cache: "no-store" }, 10_000);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

type PairingCode = { pairingCode: string; expiresAt: string };

function getSearchParams() {
  return new URLSearchParams(window.location.search);
}

export function App() {
  if (entryFor(window.location.search).phoneViewport || getSearchParams().get("preview") === "1") return <PreviewScreen />;
  return <EnrolledScreen />;
}

function PreviewScreen() {
  useLanguage();
  return <Screen />;
}

// Remount all guest content only on a confirmed change of stay or TV binding.
// The shared room poll stays subscribed, including while the child remounts.
function EnrolledScreen() {
  const room = useRoomState(), stay = room.state?.stay ?? null, booked = room.state?.language;
  useLanguage();
  const known = !room.paired || !!room.state;
  useEffect(() => { if (known) setGuest(stay, booked); }, [known, stay, booked]);
  // Effects run after the old screen and its tuner have been unmounted.
  // Retry on the next room response if the receipt was lost.
  useEffect(() => {
    const resetId = room.state?.resetId;
    if (!resetId) return;
    void roomFetch("/api/tv/room/reset", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resetId }),
    }).catch(() => undefined);
  }, [room.state]);
  // A removed TV must never fall back to an unverified room in the URL.
  if (!room.paired && needsSetup()) return <SetupTvView title="Contact reception to reconnect this TV"
    onCancel={() => window.location.reload()}
    onDone={number => window.location.replace("?view=tv&room=" + encodeURIComponent(number))} />;
  return <><Screen key={room.generation} enrollment={room} /><StayGreeting state={room.state} /></>;
}

function Screen({ enrollment }: { enrollment?: ReturnType<typeof useRoomState> }) {
  const [codeVersion, refreshCode] = useState(0);
  const params = getSearchParams();
  const view = params.get("view");
  const customPageSlug = params.get("slug")?.trim() ?? "";
  const requestedRoom = params.get("room") ?? "101";
  // Never fetch a previous room's guest data or code while resolving the TV's assignment.
  const roomNumber = enrollment?.paired ? enrollment.state?.room ?? "" : requestedRoom;
  const tv = params.get("tv");
  const preview = params.get("preview") === "1";

  const codeFromQuery = params.get("code");
  const wantsPair =
    params.get("pair") === "1" ||
    params.get("pair") === "true" ||
    (codeFromQuery !== null && codeFromQuery !== "");

  const landing = useLiveData(wantsPair ? null : () => getJson<LandingPageData>("/api/landing-page"), 30_000, []);
  const wantsHome = ["tv", "menus", "services", "events", "gallery", "wifi", "weather", "videos", "music", "documents", "iptv", "guest-services", "films", "phone"].includes(view ?? "");
  const meeting = useLiveData(roomNumber && view === "meeting" ? () => getJson<MeetingRoom>(`/api/rooms/${encodeURIComponent(roomNumber)}/meeting`) : null, 15_000, [view, roomNumber]);
  const meetingCode = useLiveData(
    view === "meeting" && meeting.data?.on ? () => getJson<PairingCode>(`/api/rooms/${encodeURIComponent(roomNumber)}/pairing-code`, true) : null, 60_000,
    // Another event has another code.
    [roomNumber, meeting.data?.on?.startsAt], (c) => new Date(c.expiresAt).getTime() - Date.now() + 1000, true);
  const vacant = enrollment?.state?.occupied === false;
  const needsCode = !vacant && !!roomNumber && view !== "meeting" && !wantsPair && !wantsHome && view !== "page" && !preview &&
    !!landing.data?.instructions?.some(step => step.iconType === "qr");
  // Codes rotate on the server when they expire and when staff end a stay, so the TV must follow them.
  const pairing = useLiveData(
    !needsCode ? null : () => getJson<PairingCode>(`/api/rooms/${encodeURIComponent(roomNumber)}/pairing-code`, true),
    60_000,
    [roomNumber, needsCode, codeVersion],
    (c) => new Date(c.expiresAt).getTime() - Date.now() + 1000, true,
  );
  const guest = useLiveData(
    // The console preview must never show a real guest's name.
    vacant || !roomNumber || wantsPair || preview || view === "meeting" ? null : () => getJson<GuestExperience>(`/api/rooms/${encodeURIComponent(roomNumber)}/guest-experience`, true),
    15_000,
    [roomNumber, wantsPair, preview, vacant], undefined, true,
  );

  const homeQuery = `room=${encodeURIComponent(roomNumber)}${tv ? `&tv=${encodeURIComponent(tv)}` : ""}`;
  const live = useLiveData(roomNumber && wantsHome && !preview ? () => getJson<TvHome>(`/api/tv/home?${homeQuery}`, !!getToken()) : null, 30_000, [roomNumber, tv, preview]);
  const local = useLiveData(view === "tv" || view === "weather" ? () => getJson<LocalInfo>("/api/tv/local-info") : null, 60_000, [view]);
  // The console embeds the TV in an iframe and posts the draft home to it.
  const [previewHour, setPreviewHour] = useState<number>();
  const castPreview = preview && view === "cast";
  const [castDraft, setCastDraft] = useState<LandingPageData | null>(null);
  const [previewHome, setPreviewHome] = useState<TvHome | null>(null);
  useEffect(() => {
    if (!preview) return;
    if (castPreview && window.parent !== window && document.referrer) {
      const origin = new URL(document.referrer).origin;
      const onCast = (e: MessageEvent) => {
        if (e.source !== window.parent || e.origin !== origin || e.data?.type !== "cast-preview") return;
        if (Array.isArray(e.data.draft?.instructions)) setCastDraft(e.data.draft);
      };
      window.addEventListener("message", onCast);
      window.parent.postMessage({ type: "cast-preview-ready" }, origin);
      return () => window.removeEventListener("message", onCast);
    }
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent || e.data?.type !== "tv-preview") return;
      setPreviewHome(e.data.home as TvHome);
      setPreviewHour(Number.isInteger(e.data.hour) && e.data.hour >= 0 && e.data.hour < 24 ? e.data.hour : undefined);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [preview, castPreview]);
  const home = preview ? previewHome : live.data;
  useEffect(() => { if (home) (preview ? setPreview : setHotel)(home.language); }, [preview, home]);

  const landingPageData = castPreview ? castDraft ?? landing.data : landing.data;
  const guestExperience = vacant || guest.failing ? null : guest.data;
  // Only a screen with nothing to show yet shows the connecting message; a working screen stays up during blips.
  const connecting = !landingPageData && landing.failing;

  // Room messages and wake-up calls ride over the TV screens; never in the console preview.
  const withRoom = (screen: ReactElement) => preview ? screen : <>{screen}<RoomOverlay /></>;

  if (wantsPair) {
    return <PairDeviceView />;
  }

  if (enrollment?.paired && !roomNumber)
    return <ConnectingScreen connecting label="Checking room assignment…" />;

  if (view === "meeting") {
    if (!landingPageData || !meeting.data) return <ConnectingScreen connecting={connecting || meeting.failing} label="Loading this room…" />;
    return <MeetingRoomView key={meeting.data.on?.startsAt} landing={landingPageData} room={meeting.data} code={meetingCode.data?.pairingCode ?? null} failing={meetingCode.failing} />;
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
    return withRoom(<CustomPageView apiBase={API_BASE} slug={customPageSlug} />);
  }

  if (view === "menus" || view === "services" || view === "events" || view === "gallery" || view === "wifi" || view === "weather" || view === "videos" || view === "music" || view === "documents" || view === "iptv" || view === "guest-services" || view === "films" || view === "phone") {
    if (!landingPageData || !home) return withRoom(<ConnectingScreen connecting={connecting || live.failing} label={t("Loading…")} />);
    const tile = home.tiles.find((t) => t.id === params.get("tile") && t.type === view);
    // A tile unpublished since the link was made sends the guest home.
    if (!tile) return withRoom(<TvHomeView previewHour={previewHour} home={home} landing={landingPageData} roomNumber={roomNumber} guestExperience={guestExperience} tv={tv} localInfo={local.data} />);
    const p = { tile, theme: home.theme, roomNumber, tv };
    if (view === "menus") return withRoom(<MenusView landing={landingPageData} {...p} />);
    // Live TV switched off for this class (or a stale link) sends the guest home, never to pairing.
    if (view === "iptv") return withRoom(home.liveTv !== "off" ? <IptvView {...p} hls={home.liveTv === "appliance-hls"} castTile={home.tiles.find(t => t.type === "cast")} /> : <TvHomeView previewHour={previewHour} home={home} landing={landingPageData} roomNumber={roomNumber} guestExperience={guestExperience} tv={tv} localInfo={local.data} />);
    if (view === "weather") return withRoom(<WeatherView {...p} info={local.data} />);
    if (view === "guest-services") return withRoom(<GuestServicesView {...p} />);
    if (view === "films") return withRoom(<FilmsView {...p} />);
    if (view === "phone") return withRoom(<PhoneCallsView {...p} />);
    const V = { services: ServicesView, events: EventsView, gallery: GalleryView, wifi: WifiView, videos: VideosView, music: MusicView, documents: DocumentsView }[view];
    return withRoom(<V {...p} />);
  }

  if (view === "tv") {
    if (!landingPageData || !home) return withRoom(<ConnectingScreen connecting={connecting || live.failing} label={t("Loading guest experience…")} />);
    return withRoom(<TvHomeView previewHour={previewHour} home={home} landing={landingPageData} roomNumber={roomNumber} guestExperience={guestExperience} tv={tv} localInfo={local.data} />);
  }

  if (!landingPageData) return <ConnectingScreen connecting={connecting} label={t("Loading guest experience…")} />;

  // No placeholder code: a QR with a made-up code would send guests to a pairing that can't work.
  const code = pairing.data?.pairingCode && /^\d{4}$/.test(pairing.data.pairingCode)
    ? pairing.data.pairingCode : null;
  const pairUrl = code ? buildPairingUrl(landingPageData, roomNumber, code) : "";

  return withRoom(
    <EnterpriseCastingView
      homeHref={preview ? undefined : `?view=tv&${homeQuery}`}
      data={landingPageData}
      roomNumber={roomNumber}
      vacant={vacant}
      pairingUrl={pairUrl}
      resetCasting={enrollment?.state?.canResetCasting && enrollment.state.occupied &&
        enrollment.state.room === roomNumber && enrollment.state.stay ? async expiresAt => {
          const result = await enrollment.act({ type: "reset-casting", expiresAt });
          // A lost response can still mean the old code has been revoked.
          refreshCode(n => n + 1);
          return "error" in result ? result.error : null;
        } : undefined}
      pairingCode={code}
      expiresAt={pairing.data?.expiresAt}
      pairingFailed={pairing.failing}
      preview={preview}
      pairingLoading={!code}
      guestBanner={guest.failing ? null : guestExperience?.personalizedWelcome ?? null}
    />
  );
}

/** Shown only until the first content arrives; it retries by itself, so guests never need to act. */
function ConnectingScreen({ connecting, label }: { connecting: boolean; label: string }) {
  return (
    <div className="loading-screen" role="status">
      <div style={{ textAlign: "center", maxWidth: 440, padding: 20 }}>
        <p>{connecting ? t("Connecting to the hotel system…") : label}</p>
        {connecting && import.meta.env.DEV && (
          <p style={{ fontSize: "0.85rem", marginTop: 16, opacity: 0.7 }}>Dev: is the API running at {API_BASE}?</p>
        )}
      </div>
    </div>
  );
}
