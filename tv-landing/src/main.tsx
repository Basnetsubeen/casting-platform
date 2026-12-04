import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { PortalView } from "./views/PortalView";

const params = new URLSearchParams(window.location.search);
// The Wi-Fi sign-in page runs before the guest is online; it must not start the TV app's fetches.
const isPortal = params.get("view") === "portal";
// Same test as App's wantsPair: these pages open on the guest's phone, not the TV.
const isPair = params.get("pair") === "1" || params.get("pair") === "true" || Boolean(params.get("code"));

// index.html fixes the viewport at 1920×1080 for the TV; phones need their own width.
if (isPortal || isPair) {
  document.querySelector('meta[name="viewport"]')?.setAttribute("content", "width=device-width, initial-scale=1");
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{isPortal ? <PortalView /> : <App />}</React.StrictMode>
);
