import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { PortalView } from "./views/PortalView";

// The Wi-Fi sign-in page runs before the guest is online; it must not start the TV app's fetches.
const isPortal = new URLSearchParams(window.location.search).get("view") === "portal";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{isPortal ? <PortalView /> : <App />}</React.StrictMode>
);
