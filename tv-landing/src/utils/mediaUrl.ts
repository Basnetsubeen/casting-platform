import { API_BASE } from "./apiBase";

/** Full URL of an uploaded file, from its "/media/files/<id>" path or its bare id. */
export function mediaUrl(pathOrId: string): string {
  if (/^https?:\/\//.test(pathOrId)) return pathOrId;
  return `${API_BASE}${pathOrId.startsWith("/") ? pathOrId : `/media/files/${encodeURIComponent(pathOrId)}`}`;
}

/** An image link as typed: a hotel library file ("/media/...") loads from the API, anything else as is. */
export function imageSrc<T extends string | null | undefined>(link: T): T | string {
  return link?.startsWith("/media/") ? mediaUrl(link) : link;
}

/** Stops a player and drops its source so the TV frees the decoder and the connection. */
export function stopMedia(el: HTMLMediaElement | null) {
  if (!el) return;
  el.pause();
  el.removeAttribute("src");
  el.load();
}

export const isBack = (key: string) => key === "Escape" || key === "Backspace" || key === "GoBack" || key === "BrowserBack" || key === "XF86Back";
