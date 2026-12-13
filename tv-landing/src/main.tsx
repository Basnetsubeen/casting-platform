import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";

// Separate bundles: a guest's phone on the Wi-Fi sign-in page downloads only the portal, not the TV app and its fonts.
const App = lazy(() => import("./App").then((m) => ({ default: m.App })));
const PortalView = lazy(() => import("./views/PortalView").then((m) => ({ default: m.PortalView })));

const params = new URLSearchParams(window.location.search);
// The Wi-Fi sign-in page runs before the guest is online; it must not start the TV app's fetches.
const isPortal = params.get("view") === "portal";
// Same test as App's wantsPair: these pages open on the guest's phone, not the TV.
const isPair = params.get("pair") === "1" || params.get("pair") === "true" || Boolean(params.get("code"));

// index.html fixes the viewport at 1920×1080 for the TV; phones need their own width.
if (isPortal) document.title = "Guest Wi-Fi";
if (isPortal || isPair) {
  document.querySelector('meta[name="viewport"]')?.setAttribute("content", "width=device-width, initial-scale=1");
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Suspense fallback={null}>{isPortal ? <PortalView /> : <App />}</Suspense>
  </React.StrictMode>
);
