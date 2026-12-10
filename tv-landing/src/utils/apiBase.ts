/**
 * Default origin for the backend/casting-proxy APIs: the same host this page was
 * loaded from, on the given port. A hardcoded "localhost" default would only ever
 * work when this page is viewed on the exact machine running the stack — never
 * from a real guest's phone or an in-room TV reached over the LAN or a real
 * deployment hostname. Only used when VITE_BACKEND_URL / VITE_CASTING_PROXY_URL
 * isn't explicitly set.
 */
export function defaultApiBase(port: number): string {
  return `${window.location.protocol}//${window.location.hostname}:${port}`;
}

/** The backend origin every screen talks to. */
export const API_BASE: string = import.meta.env.VITE_BACKEND_URL ?? defaultApiBase(4000);
