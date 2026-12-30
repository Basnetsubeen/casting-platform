/** The hotel this tab manages through the hub, when it does. Each tab has its own. */
export type Remote = { id: string; hotel: string; hotelId: string };
const REMOTE_KEY = "cms.remote";
export const remote: Remote | null = (() => {
  try { return JSON.parse(sessionStorage.getItem(REMOTE_KEY) ?? "null") as Remote | null; } catch { return null; }
})();
/** On a hub "/" leads to /fleet. This cookie lets it lead to the hotel's first page instead (next.config.js). */
const REMOTE_COOKIE = "cx-remote";
export const isHubTab = () => !remote && document.cookie.split("; ").includes(REMOTE_COOKIE + "=1");
export function enterRemote(r: Remote, room?: string | null) {
  sessionStorage.setItem(REMOTE_KEY, JSON.stringify(r));
  document.cookie = REMOTE_COOKIE + "=1; path=/; SameSite=Strict";
  window.location.replace(room && room.length <= 128 ? "/rooms/troubleshoot?room=" + encodeURIComponent(room) : "/");
}
export const hub = process.env.NEXT_PUBLIC_BACKEND_URL?.trim().replace(/\/$/, "") || "/casting-api";
export function leaveRemote(token: string | null, to = "/fleet") {
  if (remote && token) void fetch(hub + "/api/fleet/remote/" + remote.id, { method: "DELETE", keepalive: true, headers: { Authorization: "Bearer " + token } }).catch(() => {});
  sessionStorage.removeItem(REMOTE_KEY);
  window.location.assign(to);
}

export const backendUrl = remote ? hub + "/api/fleet/remote/" + remote.id : hub;

export const propertyName =
  remote?.hotel ?? process.env.NEXT_PUBLIC_PROPERTY_NAME ?? "Hotel property";
export const appVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.1.0";

/** Guest TV app (Vite) — used for “preview” links from the CMS. */
export const tvAppOrigin = (
  process.env.NEXT_PUBLIC_TV_APP_URL ?? "http://localhost:5173"
).replace(/\/$/, "");
