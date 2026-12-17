import { api } from "../../lib/api";
import { backendUrl } from "../../lib/cms-config";
import type { MediaItem } from "./types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Chunked, resumable upload. Pass resumeId to continue an unfinished one (same file). */
export async function uploadFile(
  token: string,
  file: File,
  opts: { onProgress: (sent: number, total: number) => void; signal?: AbortSignal; resumeId?: string },
): Promise<{ item: MediaItem; warnings: string[] }> {
  let id = opts.resumeId;
  let chunkSize = 8 * 1024 ** 2;
  let offset = 0;
  if (id) {
    const s = await api<{ received: number; size: number }>(token, `/api/library/uploads/${id}`);
    if (s.size !== file.size) throw new Error("Pick the same file to resume");
    offset = s.received;
  } else {
    const s = await api<{ id: string; chunkSize: number }>(token, "/api/library/uploads", { method: "POST", body: { name: file.name, size: file.size } });
    id = s.id;
    chunkSize = s.chunkSize;
  }
  opts.onProgress(offset, file.size);
  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(`${backendUrl}/api/library/uploads/${id}?offset=${offset}`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
          body: file.slice(offset, end),
          signal: opts.signal,
        });
        const body = (await res.json().catch(() => null)) as { received?: number; message?: string } | null;
        if (res.status === 409 && typeof body?.received === "number") { offset = body.received; break; }
        if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`);
        offset = body?.received ?? end;
        break;
      } catch (e) {
        // Only network failures (fetch TypeError) retry; server refusals and aborts surface.
        if (!(e instanceof TypeError) || attempt >= 3 || opts.signal?.aborted) throw e;
        await sleep(2000 * 2 ** attempt);
      }
    }
    opts.onProgress(offset, file.size);
  }
  return api<{ item: MediaItem; warnings: string[] }>(token, `/api/library/uploads/${id}/finish`, { method: "POST", body: {} });
}
