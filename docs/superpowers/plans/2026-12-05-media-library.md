# Media library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hotels upload videos, music, posters and PDFs to the appliance, put them in playlists, and show them on the room TVs through new Videos, Music and Documents tiles and a theme video background.

**Architecture:** The backend stores files on a `media` Docker volume at `/data/media`, receives them as resumable 8 MB raw-byte chunks, checks each finished file by its contents, and serves it with range support. The existing `MediaGallery` table gains upload fields, and a new `MediaPlaylist` table is added. The TV classes code (`backend/src/tv`) gains three tile types whose items are playlists or PDFs. The console gets a Media library panel under Guest content. The TV app gets three remote-driven players. The OS image grows its persistence partition on every boot.

**Tech Stack:** Fastify 4, zod, Prisma/Postgres, vitest (backend); Next.js 14 (cms); React + Vite + vitest + jsdom (tv-landing), plus `pdfjs-dist` (new); Debian live-build (os-image).

**Spec:** `docs/superpowers/specs/2026-12-05-media-library-design.md`

## Global Constraints

- Accepted formats only: MP4 with an H.264 (`avc1`) video track; MP3; AAC in M4A or ADTS; JPEG, PNG, WebP; PDF. Never SVG, HTML or anything else. The kind and MIME type come from the content check, never from the file name or the browser.
- Kinds stored in `MediaGallery.type`: `IMAGE`, `VIDEO`, `AUDIO`, `PDF`.
- Max file size 4 GB (`4 * 1024 ** 3` bytes). Chunk size 8 MB (`8 * 1024 ** 2`). Unfinished uploads expire after 24 h.
- Free-space guard: refuse any upload (images too) that would leave less than 2 GB (`2 * 1024 ** 3`) free, counting the unreceived bytes of every open upload as reserved. Checked at start and at each chunk.
- Files stored as `/data/media/<id>.<ext>`, never under the uploaded name. Partial uploads go in `/data/media/.uploads/`.
- Served at `GET /media/files/:id` (public, active uploaded items only), with range support, the stored MIME type, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox`.
- Exact copy:
  - Unsupported file: "This file type isn't supported. Upload MP4 (H.264) video, MP3 or AAC audio, JPEG, PNG or WebP images, or PDF."
  - Non-H.264 video: "This video isn't H.264. Export it as MP4 (H.264, AAC) and upload again."
  - Damaged file: "This file is incomplete or damaged. Upload it again."
  - Video warning: "This may stutter on some TVs — export at 1080p with 'fast start' for best results."
  - No space: "Not enough free space on the server for this file."
  - Too big: "Files can be up to 4 GB."
- Videos, Music, Documents, playlists and theme backgrounds use uploaded files only. Link rows stay `IMAGE` and keep working in the Gallery tile.
- Tile `items: "all"`: Videos → all VIDEO playlists, Music → all AUDIO playlists, Documents → every PDF. `"all"` never blocks a delete.
- In use (blocks delete, the message says where): an item in a playlist, a video's poster, an image picked by a Gallery tile, a PDF picked by a Documents tile, a playlist picked by a Videos or Music tile, a video used as a theme background. Both the draft and the published versions of classes and themes count.
- An item may be in several playlists, but only once in each.
- Staff routes need `content.manage`. Guest screens are English only.
- No new backend dependency (no multipart, no static plugin). The only new dependency is `pdfjs-dist` in tv-landing.

## Review Focus

1. **Two large uploads near the free-space limit:** the second is refused at start, not halfway through. Test: `uploads.test.ts › reserves declared size`.
2. **Resume after a dropped connection:** a chunk sent at a stale offset gets 409 with the true `received`, and the upload continues from there. A backend restart keeps open uploads. Tests: `stale offset`, `survives restart`.
3. **Range edge cases:** `bytes=-500` (suffix range), `bytes=N-` (open-ended), a start past the end (416), and no Range header (200, full file). Test: `media-routes.test.ts › range`.
4. **A renamed file:** an HTML file named `.mp4`, or a PNG declared as video, is classified by its content: refused, or stored as what it really is. Test: `media-sniff.test.ts › html renamed`.
5. **Deleting something a class still uses:** a playlist picked by a published class tile, or a video used as a theme draft background, is refused with the class or theme name. Test: `media-usage.test.ts`.

---

### Task 1: Content check

**Files:**
- Create: `backend/src/media/sniff.ts`
- Test: `backend/test/media-sniff.test.ts`

**Interfaces:**
- Produces:
  - `type Kind = "IMAGE" | "VIDEO" | "AUDIO" | "PDF"`
  - `type Check = { ok: true; kind: Kind; mime: string; ext: string; warnings: string[] } | { ok: false; message: string }`
  - `checkFile(path: string): Promise<Check>`
  - exported copy constants `UNSUPPORTED`, `NOT_H264`, `DAMAGED`, `STUTTER_WARNING` (strings from Global Constraints)

Classification:

| Content | kind | mime | ext |
|---|---|---|---|
| `FF D8 FF` | IMAGE | image/jpeg | jpg |
| `89 50 4E 47 0D 0A 1A 0A` | IMAGE | image/png | png |
| `RIFF????WEBP` | IMAGE | image/webp | webp |
| `%PDF-` | PDF | application/pdf | pdf |
| `ID3`, or MPEG frame sync with layer ≠ 00 | AUDIO | audio/mpeg | mp3 |
| ADTS sync `FFF1` / `FFF9` (layer 00) | AUDIO | audio/aac | aac |
| ISO-BMFF `ftyp`, no video track, has a `soun` track | AUDIO | audio/mp4 | m4a |
| ISO-BMFF `ftyp` with an `avc1` video track | VIDEO | video/mp4 | mp4 |

- An ISO-BMFF file with a video track that is not `avc1` → `NOT_H264`.
- An ISO-BMFF file with no `moov`, or a box size running past the end of the file → `DAMAGED`.
- Anything else → `UNSUPPORTED`.
- MP4 walking reads boxes with file-handle reads at offsets, never the whole file, and descends `moov → trak → mdia → (hdlr, minf → stbl → stsd)`. The width and height come from `tkhd` (16.16 fixed point). `fastStart` = `moov` comes before `mdat`.
- `STUTTER_WARNING` is added when height > 1080 or width > 1920, or when the file is not fast-start.

- [ ] **Step 1: Write the failing tests.** Build fixtures in the test with a small `box(type, ...children)` helper written to a temp dir. Tests, each asserting the exact `Check`:
  - `jpeg`, `png`, `webp`, `pdf`, `mp3 (ID3)`, `mp3 (frame sync)`, `aac adts`;
  - `m4a`: ftyp + moov with one `soun` trak → AUDIO audio/mp4 m4a;
  - `h264 fast start 1080p`: moov before mdat, 1920×1080 → VIDEO, `warnings: []`;
  - `h264 moov at end` → VIDEO with `[STUTTER_WARNING]`;
  - `h264 4k` (3840×2160) → `[STUTTER_WARNING]`;
  - `hevc` (`hvc1` sample entry) → `{ ok: false, message: NOT_H264 }`;
  - `html renamed` (`<!doctype html>` bytes) → `UNSUPPORTED`;
  - `svg` (`<svg`) → `UNSUPPORTED`;
  - `truncated mp4` (moov size runs past the end) → `DAMAGED`;
  - `empty file` → `UNSUPPORTED`.
- [ ] **Step 2: Run the tests and watch them fail.** Run `cd backend && npx vitest run test/media-sniff.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `checkFile` in `backend/src/media/sniff.ts`.**
- [ ] **Step 4: Run the tests and watch them pass.** Run the same command. Expected: PASS.
- [ ] **Step 5: Commit.** Message: "Media: check uploaded files by their contents".

### Task 2: Media store, migration and usage lookup

**Files:**
- Modify: `backend/prisma/schema.prisma` (model `MediaGallery`; new model `MediaPlaylist`)
- Create: `backend/prisma/migrations/20261209120000_media_library/migration.sql`
- Create: `backend/src/media/store.ts`, `backend/src/media/usage.ts`
- Modify: `backend/src/tv/schema.ts` (`TILE_TYPES` gains `"videos"`, `"music"`, `"documents"`; `themeJson` gains `backgroundVideoId: z.string().min(1).max(60).nullish()`)
- Test: `backend/test/media-store.test.ts`, `backend/test/media-usage.test.ts`, `backend/test/tv-schema.test.ts`

**Interfaces:**
- Consumes: `Kind` (Task 1); `ClassJson`, `ThemeJson` (`backend/src/tv/schema.ts`, with the fields this task adds).
- Produces:
  - `type MediaItem = { id: string; title: string; description: string | null; url: string; type: Kind; category: string; isActive: boolean; sortOrder: number; uploaded: boolean; fileName: string | null; mime: string | null; bytes: number | null; posterId: string | null }`
  - `type Playlist = { id: string; name: string; kind: "VIDEO" | "AUDIO"; itemIds: string[] }`
  - `interface MediaStore`:
    - `items(): Promise<MediaItem[]>` and `item(id): Promise<MediaItem | null>`
    - `createUploaded(d: { id: string; title: string; type: Kind; fileName: string; mime: string; bytes: number }): Promise<MediaItem>` sets `uploaded: true` and `url: "/media/files/<id>"`
    - `updateItem(id, patch: Partial<Pick<MediaItem, "title" | "description" | "posterId">>): Promise<MediaItem>` and `removeItem(id): Promise<void>`
    - `playlists(): Promise<Playlist[]>`, `createPlaylist(p: Omit<Playlist, "id">): Promise<Playlist>`, `updatePlaylist(id, p: Partial<Omit<Playlist, "id" | "kind">>): Promise<Playlist>` and `removePlaylist(id): Promise<void>`
  - `MemoryMediaStore` and `PrismaMediaStore` both implement it. `NotFound` reuses `backend/src/tv/store.ts`.
  - `mediaUsage(target: { kind: "item" | "playlist"; id: string }, ctx: { items: MediaItem[]; playlists: Playlist[]; classes: { name: string; draft: ClassJson; published: ClassJson | null }[]; themes: { name: string; draft: ThemeJson; published: ThemeJson | null }[] }): string[]` returns one line per place, de-duplicated:
    - `Playlist "Spa"`
    - `Poster of "Welcome"`
    - `Tile "Videos" in class "Standard"`
    - `Background of theme "Corporate blue"`

Migration:
- Add to `MediaGallery`: `uploaded BOOLEAN NOT NULL DEFAULT false`, `fileName TEXT`, `mime TEXT`, `bytes BIGINT`, `posterId TEXT`.
- Run `UPDATE "MediaGallery" SET type = 'IMAGE'` for existing rows.
- Create table `MediaPlaylist` (`id TEXT PK`, `name TEXT NOT NULL`, `kind TEXT NOT NULL`, `itemIds TEXT[] NOT NULL DEFAULT '{}'`, `createdAt`, `updatedAt`).
- The Prisma store converts `bytes` BigInt → number.

- [ ] **Step 1: Write the failing tests.**
  - `tv-schema.test.ts`: a `videos` tile with `items: ["p1"]` is valid; the theme accepts `backgroundVideoId: "v1"` and `null`.
  - `media-store.test.ts` (memory store):
    - `createUploaded` sets `url` to `/media/files/<id>` and `uploaded: true`;
    - `updatePlaylist` keeps the order of `itemIds`;
    - `removeItem` of an unknown id throws `NotFound`.
  - `media-usage.test.ts`:
    - an item in two playlists → two lines;
    - a poster;
    - a gallery tile picking an image (in draft only) → `Tile "Posters" in class "Standard"`;
    - a documents tile picking a PDF;
    - a videos tile picking a playlist in a published class;
    - a theme whose draft `backgroundVideoId` is the item;
    - a tile with `items: "all"` → no line;
    - an unused item → `[]`.
- [ ] **Step 2: Run the tests and watch them fail.** Run `cd backend && npx vitest run test/media-store.test.ts test/media-usage.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add the schema change and the migration SQL, run `npx prisma generate`, then write `store.ts` and `usage.ts`.
- [ ] **Step 4: Run the tests again.** Expected: PASS. Then run `npx tsc --noEmit`. Expected: clean.
- [ ] **Step 5: Commit.** Message: "Media: library and playlist storage, usage lookup".

### Task 3: Resumable uploads

**Files:**
- Create: `backend/src/media/uploads.ts`
- Test: `backend/test/media-uploads.test.ts`

**Interfaces:**
- Produces:
  - `class UploadError extends Error { constructor(public status: number, message: string, public received?: number) }`
  - `type OpenUpload = { id: string; name: string; size: number; received: number; startedAt: number }`
  - `class Uploads`, constructed as `new Uploads(dir: string, opts?: { now?: () => number; freeBytes?: () => Promise<number> })`. The default `freeBytes` uses `fs.promises.statfs(dir)` (`bavail * bsize`). Methods:
    - `start(name: string, size: number): Promise<OpenUpload>` — 400 "Files can be up to 4 GB." when the size is over the limit; 400 when the size is ≤ 0; 507 "Not enough free space on the server for this file." when `free - reservedByOthers - size < 2 GB`.
    - `status(id): Promise<OpenUpload>` — 404 when the upload is unknown.
    - `append(id: string, offset: number, chunk: Buffer): Promise<number>` returns the new `received`. It gives 409 with `received` when `offset !== received`; 400 "More data than the declared size" when the chunk would pass `size`; 400 when the chunk is over 8 MB; and 507 when the free-space check fails again.
    - `finish(id): Promise<{ path: string; name: string; size: number }>` — 400 "Upload isn't complete yet" unless `received === size`. It removes the upload's metadata (the caller moves the file).
    - `cancel(id): Promise<void>`
    - `list(): Promise<OpenUpload[]>`
    - `sweep(): Promise<number>` removes uploads older than 24 h and returns how many.
  - The state lives on disk: `<dir>/.uploads/<id>.part` and `<dir>/.uploads/<id>.json` (name, size, startedAt). `received` is the `.part` file's size, so a restart loses nothing. Ids come from `crypto.randomUUID()`.

- [ ] **Step 1: Write the failing tests.** Use a temp dir, a fake `now`, and `freeBytes` returning a set number.
  - `starts and appends in order`: received goes 0 → 8 MB → done.
  - `stale offset`: a chunk sent at 0 after 8 MB has arrived → `UploadError` 409 with `received === 8 MB`.
  - `refuses extra bytes`.
  - `refuses a chunk over 8 MB`.
  - `refuses over 4 GB`.
  - `reserves declared size`: with free = 7 GB, `start(3 GB)` passes and a second `start(3 GB)` gives 507.
  - `margin applies to images`: with free = 2 GB + 100 bytes, `start(1 KB)` gives 507.
  - `survives restart`: a new `Uploads(sameDir)` sees the upload with the same `received`.
  - `finish before complete` → 400.
  - `sweep after 24 h` removes the upload and returns 1.
  - `cancel` removes both files.
- [ ] **Step 2: Run the tests and watch them fail.** Run `cd backend && npx vitest run test/media-uploads.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `Uploads`.**
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit.** Message: "Media: resumable chunked uploads with a free-space guard".

### Task 4: Library routes and file serving

**Files:**
- Create: `backend/src/media/routes.ts`
- Modify: `backend/src/index.ts` (decorate and register), `docker-compose.yml` (volume), `backend/test/route-permissions.test.ts` (add `media/routes.ts` to the scanned files and the describe title)
- Test: `backend/test/media-routes.test.ts`

**Interfaces:**
- Consumes: `checkFile` (Task 1); `MediaStore`, `mediaUsage` (Task 2); `Uploads`, `UploadError` (Task 3); `app.tv` (`TvStore`: `classes()`, `themes()`).
- Produces: `registerMediaRoutes(app: FastifyInstance, opts: { dir: string })`. It needs `app.media: MediaStore` and `app.uploads: Uploads` to be decorated first (add a `declare module "fastify"` block).

All routes need `content.manage`, except `/media/files/:id`:

| Route | Body / query | Response |
|---|---|---|
| `POST /api/library/uploads` | `{ name: string(1..200), size: int }` | `201 { id, chunkSize: 8388608 }` |
| `GET /api/library/uploads` | — | `OpenUpload[]` |
| `GET /api/library/uploads/:id` | — | `{ received, size }` |
| `PUT /api/library/uploads/:id?offset=N` | raw `application/octet-stream`, route `bodyLimit` 8 MB + 1 KB | `{ received }`; 409 `{ message, received }` |
| `POST /api/library/uploads/:id/finish` | `{ title?: string(1..120) }` | `201 { item, warnings }`, or 400 `{ message }` (the refusal copy) |
| `DELETE /api/library/uploads/:id` | — | 204 |
| `GET /api/library` | — | `{ items: MediaItem[], playlists: Playlist[], storage: { usedBytes, freeBytes } }` |
| `PATCH /api/library/items/:id` | `{ title?, description?, posterId?: string \| null }` | the item. The poster must be an uploaded IMAGE, otherwise 400 "Pick an uploaded image as the poster". |
| `DELETE /api/library/items/:id` | — | 204, or 409 `{ message: "Still in use: " + lines.join("; "), usedBy: lines }` |
| `POST /api/library/playlists` | `{ name: string(1..60), kind, itemIds }` | 201 playlist |
| `PUT /api/library/playlists/:id` | `{ name?, itemIds? }` | the playlist |
| `DELETE /api/library/playlists/:id` | — | 204 or 409, as for items |
| `GET /media/files/:id` | optional `Range` | the file |

- **Finish route:** call `uploads.finish`, then `checkFile` on the `.part` file. If it is refused, delete the `.part` file and return 400. If it is accepted, create the item with a new cuid-style id (`randomUUID` is fine), rename the `.part` file to `<dir>/<id>.<ext>`, and `createUploaded`. The title defaults to the file name without its extension.
- **Playlist item ids:** every id must be an uploaded item whose kind matches the playlist (VIDEO or AUDIO), with no duplicates. Otherwise 400 "Each item can be in a playlist only once" or "Only uploaded videos can go in a video playlist" (or "…music…").
- **Item delete:** remove the row, then unlink the file; a missing file is ignored.
- **`usedBytes`:** the sum of `bytes` over uploaded items.
- **File serving:** active uploaded items only, otherwise 404. Headers: `Content-Type` = the stored `mime`, `Accept-Ranges: bytes`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Cache-Control: public, max-age=3600`. A satisfiable single range → 206 with `Content-Range`. An unsatisfiable one → 416 with `Content-Range: bytes */<size>`. Stream with `fs.createReadStream(path, { start, end })`.
- **`index.ts`:**
  - `const MEDIA_DIR = process.env.MEDIA_DIR ?? "/data/media"`, then `mkdir -p` it and its `.uploads` folder;
  - decorate `media` with `PrismaMediaStore` and `uploads` with `Uploads`, then register the routes;
  - run `uploads.sweep()` every hour (unref) and log failures;
  - remove nothing from the old `/api/media` link routes.
- **`docker-compose.yml`:** backend gets `- media:/data/media` under its volumes; add `media:` to the top-level `volumes`. The appliance compose is generated from this file, so no `build.sh` change is needed.

- [ ] **Step 1: Write the failing tests.** Use `buildTestApp`, memory stores, a temp `dir` and a `MemoryTvStore`.
  - `upload a video end to end`: start, two chunks, finish → 201, the item kind is VIDEO, and the file exists at `<dir>/<id>.mp4`.
  - `refused file is removed`: HTML bytes → 400 `UNSUPPORTED`, and no file is left behind.
  - `stale chunk` → 409 with `received`.
  - `range`:
    - no header → 200, full body;
    - `bytes=0-9` → 206, 10 bytes, `Content-Range: bytes 0-9/<size>`;
    - `bytes=-500` → the last 500 bytes;
    - `bytes=100-` → to the end;
    - `bytes=<size>-` → 416.
  - `headers`: nosniff, CSP sandbox, the stored type.
  - `inactive or link item not served` → 404.
  - `delete in use`: a playlist picked by a class tile → 409 with `usedBy` naming the class.
  - `playlist rejects duplicates and wrong kind`.
  - `poster must be an uploaded image`.
  - `staff routes need content.manage`: a role without it → 403 (pick a role from `backend/src/permissions.ts` that lacks `content.manage`).
- [ ] **Step 2: Run the tests and watch them fail.** Run `cd backend && npx vitest run test/media-routes.test.ts test/route-permissions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the routes, `index.ts` wiring, and the compose volume.**
- [ ] **Step 4: Run the full backend suite and the type check.** Run `cd backend && npm test && npx tsc --noEmit`. Expected: all tests pass, and the type check is clean.
- [ ] **Step 5: Commit.** Message: "Media: library, playlist and upload routes; file serving with ranges".

### Task 5: Videos, Music and Documents tiles; theme video background (backend)

**Files:**
- Modify: `backend/src/tv/store.ts`, `backend/src/tv/resolve.ts`
- Test: `backend/test/tv-resolve.test.ts`, `backend/test/tv-store.test.ts`

**Interfaces:**
- Consumes: tile types and `backgroundVideoId`, and the `MediaGallery`/`MediaPlaylist` tables (Task 2).
- Produces:
  - `PublicMedia` gains `posterUrl: string | null` (null for anything without a poster).
  - New `PublicPlaylist = { id: string; name: string; kind: "VIDEO" | "AUDIO"; items: PublicMedia[] }`.
  - `Content` gains `playlists: PublicPlaylist[]` and `documents: PublicMedia[]`. `ContentIds` gains `playlists` and `documents`.
  - `pool`: `videos` → VIDEO playlists with at least one item; `music` → AUDIO playlists likewise; `documents` → `c.documents`; `gallery` → IMAGE rows only (link or uploaded).
  - `PrismaTvStore.content()`:
    - `gallery` = active rows with type IMAGE;
    - `documents` = active uploaded PDFs;
    - playlists resolve `itemIds` in order to active uploaded items, dropping missing ones;
    - `posterUrl` = the poster item's `url` when it is active.

- [ ] **Step 1: Write the failing tests.**
  - resolve:
    - a videos tile with `"all"` lists only VIDEO playlists with items;
    - an empty playlist is dropped, and a tile with none left is hidden and reported by `emptyTiles`;
    - a documents tile picks PDFs by id;
    - the gallery pool excludes VIDEO rows.
  - memory store: `content()` defaults include `playlists: []` and `documents: []`.
- [ ] **Step 2: Run the tests and watch them fail.** Run `cd backend && npx vitest run test/tv-resolve.test.ts test/tv-store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full backend suite and the type check.** Run `cd backend && npm test && npx tsc --noEmit`. Expected: all tests pass, and the type check is clean.
- [ ] **Step 5: Commit.** Message: "TV: Videos, Music and Documents tiles; theme video background".

### Task 6: Console — Media library

**Files:**
- Create: `cms/app/components/media/MediaLibraryPanel.tsx` (list, filter, search, edit, delete, storage, unfinished uploads, playlists section), `cms/app/components/media/upload.ts`, `cms/app/components/media/types.ts` (mirrors `MediaItem`, `Playlist`, `OpenUpload`)
- Modify: `cms/app/components/AdminApp.tsx` (nav item `{ id: "media", label: "Media library", icon: "play", perm: "content.manage" }` under Guest content, rendering the panel), `cms/app/components/ManagementApp.tsx` (remove the `vod` nav item and its section)

**Interfaces:**
- Consumes: the Task 4 routes.
- Produces: `uploadFile(token: string, file: File, opts: { onProgress: (sent: number, total: number) => void; signal?: AbortSignal; resumeId?: string }): Promise<{ item: MediaItem; warnings: string[] }>`
  - It starts the upload (or reads the status of `resumeId`), then sends `file.slice(offset, offset + chunkSize)` with `fetch` PUT, `Content-Type: application/octet-stream` and a bearer header.
  - On a 409 it continues from the returned `received`. On a network error it retries the same chunk up to 3 times, after 2 s, 4 s and 8 s.
  - Then it calls finish.

UI rules:
- File picking:
  - Upload button: multiple files, `accept="video/mp4,audio/mpeg,audio/aac,audio/mp4,image/jpeg,image/png,image/webp,application/pdf"`. The server still decides the type.
  - Each upload shows a progress bar (`<progress>`, labelled with the file name).
  - A refusal shows the server's message in `notice notice-error`, and warnings show in `notice`.
  - Unfinished uploads are listed with Resume (the user picks the same file again; it must match name and size, otherwise "Pick the same file to resume") and Cancel.
- List:
  - Filter: All, Videos, Music, Images, Documents. Search by title.
  - Each row: kind, title, size, and an Edit form (title, description, and for videos a poster picker of uploaded images).
  - Delete (confirm). On a 409, show the `usedBy` lines.
- Storage: "Used X · Free Y". Use `kb`-style formatting; GB with one decimal place.
- Playlists section:
  - create with a name and kind;
  - add items from a matching-kind picker;
  - Up/Down/Remove buttons (same pattern as `TileCard`'s `move`);
  - Save; Delete (409 shows where it is used).
- Use the existing classes: `panel`, `field`, `input`, `select`, `notice notice-ok/notice-error`, `empty`.

- [ ] **Step 1: Write `types.ts`, `upload.ts` and the panel; wire up AdminApp; remove the Operations `vod` item.**
- [ ] **Step 2: Run the type check and the build.** Run `cd cms && ./node_modules/.bin/tsc --noEmit && npx next build`. Expected: both succeed.
- [ ] **Step 3: Commit.** Message: "Console: Media library and playlists under Guest content".

### Task 7: Console — new tiles and theme background video

**Files:**
- Modify: `cms/app/components/tv/types.ts`, `cms/app/components/tv/TileCard.tsx`, `cms/app/components/tv/ClassEditor.tsx`, `cms/app/components/tv/ThemeEditor.tsx`

**Interfaces:**
- Consumes: `GET /api/library` (Task 4); the tile and theme fields (Task 5).
- Produces:
  - `TILE_TYPES` and `TYPE_LABEL` gain `videos: "Videos"`, `music: "Music"` and `documents: "Documents"`; `ICONS` adds the needed icons if missing.
  - `ContentLists` gains `videos`, `music` and `documents`. ClassEditor fills them from `/api/library`: VIDEO playlists, AUDIO playlists, and uploaded PDFs as `{ id, name/title }`. The gallery list now includes uploaded images.
  - `ThemeJson` gains `backgroundVideoId?: string | null`. ThemeEditor adds a "Background video" select (None plus uploaded videos), with the hint "Plays muted on a loop behind the TV home. The background image shows if the video can't play."

- [ ] **Step 1: Implement.** Tile items use the same "All" or pick-list control as menus.
- [ ] **Step 2: Run the type check and the build.** Run `cd cms && ./node_modules/.bin/tsc --noEmit && npx next build`. Expected: both succeed.
- [ ] **Step 3: Commit.** Message: "Console: Videos, Music, Documents tiles and theme background video".

### Task 8: TV — players and background video

**Files:**
- Create: `tv-landing/src/views/VideosView.tsx`, `tv-landing/src/views/MusicView.tsx`, `tv-landing/src/views/DocumentsView.tsx`, `tv-landing/src/utils/mediaUrl.ts`
- Modify: `tv-landing/src/types/tvHome.ts` (tile types, `PublicPlaylist`, `backgroundVideoId`), `tv-landing/src/App.tsx` (routes for `videos`, `music` and `documents`, added to `wantsHome` and the tile-view branch), `tv-landing/src/views/TvHomeView.tsx` (background video), `tv-landing/src/components/NavIcons.tsx` (icons), `tv-landing/src/app.css`, `tv-landing/package.json` (`pdfjs-dist`)
- Test: `tv-landing/src/__tests__/MediaViews.test.tsx`

**Interfaces:**
- Consumes: `HomeTile.items` as `PublicPlaylist[]` (videos, music) or `PublicMedia[]` (documents); `theme.backgroundVideoId`.
- Produces: `mediaUrl(pathOrId: string): string`. It resolves `/media/files/...` against `API_BASE` (`tv-landing/src/utils/apiBase.ts`); given a bare id, it builds `/media/files/<id>`.

Behaviour (all screens are wrapped in `TileFrame`, as the other tile views are):

- **Videos**
  - The screen shows one row per playlist, with poster cards (or the title on a plain card when there is no poster). Arrow keys move the focus.
  - Enter opens a full-screen `<video>`. Enter plays or pauses, Left/Right seek ∓10 s, and Back (`Escape`/`Backspace`/`GoBack`) returns to the grid.
  - At the end, the next video in the playlist plays.
- **Music**
  - The screen lists the playlists. Enter plays one with `<audio>`; the screen shows "Now playing" with the track title.
  - Enter plays or pauses, Left/Right change track, and a Shuffle toggle button sits beside the player. Audio stops when leaving the screen (unmount).
- **Documents**
  - The screen lists PDFs. Enter opens one, rendered one page at a time on a canvas with `pdfjs-dist`; the worker is set with `?url` import.
  - Left/Right turn pages and Up/Down scroll. The screen shows "Page n of m". A load failure shows "This document can't be shown right now."
- **Empty states**
  - Videos: "No videos to show yet."
  - Music: "No music to show yet."
  - Documents: "No documents to show yet."
- **Background video** on the TV home: `<video muted loop autoplay playsInline>` behind the content when `backgroundVideoId` is set. On an `error` event, it is removed and the background image stays.

- [ ] **Step 1: Write the failing tests** in `MediaViews.test.tsx`. Mock `pdfjs-dist` with `vi.mock`. jsdom has no media playback, so stub `HTMLMediaElement.prototype.play`/`pause`.
  - `videos grid shows playlist and poster cards`.
  - `Enter opens the player and Escape returns`.
  - `ArrowRight seeks forward 10 s`: `currentTime` goes from 0 to 10.
  - `music Enter plays first track and ArrowRight goes to next`: the "Now playing" title changes.
  - `documents shows page 1 of 3 and ArrowRight turns to page 2` (the mock reports `numPages: 3`).
  - `empty states` (three copy strings).
  - `background video falls back`: fire `error` on the video, which is then gone, while the background image style remains.
  - `App routes view=videos`, in the style of the existing `App route` test.
- [ ] **Step 2: Run the tests and watch them fail.** Run `cd tv-landing && npx vitest run src/__tests__/MediaViews.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.** Run `npm install pdfjs-dist` in tv-landing, then build the views, routes, background video and CSS.
- [ ] **Step 4: Run the full suite, the type check and the build.** Run `cd tv-landing && npm test && ./node_modules/.bin/tsc --noEmit --jsx react-jsx --module esnext --moduleResolution bundler --target es2022 --lib es2022,dom,dom.iterable --strict --skipLibCheck --types vite/client --noUnusedLocals $(git ls-files 'src/*.ts' 'src/*.tsx' | grep -v __tests__) src/views/VideosView.tsx src/views/MusicView.tsx src/views/DocumentsView.tsx src/utils/mediaUrl.ts && npx vite build`. The new files are listed because they are not yet tracked by git. Expected: all tests pass, and the build succeeds.
- [ ] **Step 5: Commit.** Message: "TV: Videos, Music and Documents players; theme background video".

### Task 9: Appliance — grow persistence on every boot

**Files:**
- Create: `os-image/live-build-config/config/includes.chroot/usr/local/sbin/grow-persistence`, `os-image/live-build-config/config/includes.chroot/etc/systemd/system/grow-persistence.service`, `os-image/live-build-config/config/hooks/live/0018-enable-grow-persistence.hook.chroot`
- Modify: `os-image/live-build-config/config/package-lists/*.list.chroot` (add `cloud-guest-utils` for `growpart`, with a comment), `os-image/qemu-test.sh` (grow check)

**Interfaces:**
- Produces: `grow-persistence.service`: `Type=oneshot`, `Before=docker.service casting-platform.service`, `WantedBy=multi-user.target`.

The script (`sh`, `set -eu`):
1. `DEV=$(blkid -L persistence)`. If there is none, log and exit 0.
2. `DISK=/dev/$(lsblk -no pkname "$DEV")` and `PART=$(cat /sys/class/block/$(basename "$DEV")/partition)`.
3. `growpart "$DISK" "$PART"`. Exit 1 with output containing `NOCHANGE` is success; any other failure exits non-zero, so it shows in `systemctl --failed`.
4. `resize2fs "$DEV"` (an online grow of the mounted ext4).
5. Log the size before and after to the journal.

- [ ] **Step 1: Add a check to `qemu-test.sh`.** Before boot, run `qemu-img resize` on a copy of the image to 16G. After boot, over the existing SSH path, assert that `df --output=size -B1` of the persistence mount is greater than 8 GiB, and that `systemctl is-active grow-persistence` reports success (oneshot `inactive` with result `success`). On a second boot, the service logs `NOCHANGE` and succeeds.
- [ ] **Step 2: Write the script, unit and hook; add the package.**
- [ ] **Step 3: Build the image and run the QEMU test.** Follow the memory note "Appliance QEMU test" for this Mac: Intel-only `/usr/local/bin`, `caffeinate`, esbuild `BUILDPLATFORM`. Run it in the background; it takes over an hour. Expected: the existing PASS lines, plus the new grow PASS on first and second boot. Also check that `docker volume ls` on the appliance lists the `media` volume.
- [ ] **Step 4: Commit.** Message: "Appliance: grow the persistence partition to fill the disk on every boot".

### Task 10: End-to-end check in the browser

- [ ] **Step 1: Rebuild the dev stack.** Run the dev rebuild command (backend, cms, tv-landing with `--force-recreate`) and confirm the `media` volume is mounted.
- [ ] **Step 2: Check uploads in the console.** Signed in to the console:
  - upload a small H.264 MP4 (a sample already on this Mac, or one the user provides — never download one without asking), an MP3, a PNG and a PDF;
  - a renamed text file is refused with the exact copy.
- [ ] **Step 3: Check playlists, tiles and the theme background.**
  - Build a video playlist and give the video a poster.
  - Add a Videos tile to the Conference class and publish it. Try deleting the playlist: it's refused, naming the class.
  - Set a theme background video.
- [ ] **Step 4: Check the TV app** for room 201: the Videos tile plays, Music plays and Documents turns pages. Use the keyboard as the remote.
- [ ] **Step 5: Record the results** for the PR description. Nothing is committed in this task.
