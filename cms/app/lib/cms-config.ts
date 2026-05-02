export const backendUrl = (() => {
  const direct = process.env.NEXT_PUBLIC_BACKEND_URL?.trim();
  if (direct) return direct.replace(/\/$/, "");
  return "/casting-api";
})();

export const adminUsername =
  process.env.NEXT_PUBLIC_ADMIN_USERNAME ?? "admin";
export const adminPassword =
  process.env.NEXT_PUBLIC_ADMIN_PASSWORD ?? "admin123";

export const propertyName =
  process.env.NEXT_PUBLIC_PROPERTY_NAME ?? "Hotel property";
export const appVersion = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.1.0";

/** Guest TV app (Vite) — used for “preview” links from the CMS. */
export const tvAppOrigin = (
  process.env.NEXT_PUBLIC_TV_APP_URL ?? "http://localhost:5173"
).replace(/\/$/, "");
