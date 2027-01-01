import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";

import { startLanguage } from "./i18n";
import { entryFor } from "./utils/entry";
import { loadWebapis } from "./utils/standby";

// Separate bundles: a guest's phone on the Wi-Fi sign-in page downloads only the portal, not the TV app and its fonts.
const App = lazy(() => import("./App").then((m) => ({ default: m.App })));
const PhoneLiveView = lazy(() => import("./views/PhoneLiveView").then((m) => ({ default: m.PhoneLiveView })));
const PortalView = lazy(() => import("./views/PortalView").then((m) => ({ default: m.PortalView })));

const EmergencyGate = lazy(() => import("./guest/Emergency").then((m) => ({ default: m.EmergencyGate })));
const LobbyScreen = lazy(() => import("./views/LobbyScreen").then((m) => ({ default: m.LobbyScreen })));

// The Wi-Fi sign-in page runs before the guest is online; it must not start the TV app's fetches. Neither does the phone TV page.
const { page, phoneViewport } = entryFor(window.location.search);

// The console shows drafts in this page. It must not look like a room.
const preview = new URLSearchParams(window.location.search).get("preview") === "1";

// index.html fixes the viewport at 1920×1080 for the TV; phones need their own width.
if (page === "portal") document.title = "Guest Wi-Fi";
if (phoneViewport) {
  document.querySelector('meta[name="viewport"]')?.setAttribute("content", "width=device-width, initial-scale=1");
}

if (!phoneViewport && !preview) loadWebapis();

// A TV starts in the language it had. The portal and the console's preview have their own.
const words = !phoneViewport && !preview && page !== "screen" ? startLanguage() : Promise.resolve();

void words.then(() => ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Suspense fallback={null}>{page === "portal" ? <PortalView /> : page === "live" ? <PhoneLiveView /> : page === "screen" ? <EmergencyGate><LobbyScreen /></EmergencyGate> : phoneViewport || preview ? <App /> : <EmergencyGate><App /></EmergencyGate>}</Suspense>
  </React.StrictMode>
));
