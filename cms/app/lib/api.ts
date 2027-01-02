import { backendUrl, remote } from "./cms-config";

/** JSON call to the backend; throws the API's own message on failure. */
export async function api<T>(token: string, path: string, init?: { method?: string; body?: unknown; contentType?: string; noCache?: boolean; signal?: AbortSignal }): Promise<T> {
  // A file goes as-is (raw bytes); anything else as JSON.
  const raw = typeof Blob !== "undefined" && init?.body instanceof Blob;
  const res = await fetch(`${backendUrl}${path}`, {
    method: init?.method ?? "GET",
    signal: init?.signal,
    headers: {
      ...(init?.noCache ? { "Cache-Control": "no-cache" } : {}),
      Authorization: `Bearer ${token}`,
      ...(init?.body !== undefined ? { "Content-Type": raw ? init.contentType ?? (init.body as Blob).type : "application/json" } : {}),
    },
    body: init?.body === undefined ? undefined : raw ? (init.body as Blob) : JSON.stringify(init.body),
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (remote && res.status === 410) window.dispatchEvent(new Event("remote-ended"));
  if (!res.ok) throw Object.assign(new Error((body as { message?: string } | null)?.message ?? `HTTP ${res.status}`), { status: res.status });
  return body as T;
}
