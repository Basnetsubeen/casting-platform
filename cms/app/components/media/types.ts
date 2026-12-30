// Mirrors backend/src/media/routes.ts.
export type MediaItem = {
  id: string; title: string; description: string; url: string;
  type: "IMAGE" | "VIDEO" | "AUDIO" | "PDF";
  category: string; isActive: boolean; sortOrder: number;
  uploaded: boolean; fileName: string | null; mime: string | null; bytes: number | null; posterId: string | null; groupOnly?: boolean;
};
export type Playlist = { id: string; name: string; kind: "VIDEO" | "AUDIO"; itemIds: string[] };
export type OpenUpload = { id: string; name: string; size: number; received: number; startedAt: string };
export type Library = { items: MediaItem[]; playlists: Playlist[]; storage: { usedBytes: number; freeBytes: number } };
