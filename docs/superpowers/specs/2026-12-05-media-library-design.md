# Media library — design

Date: 2026-12-05. Status: draft for owner approval.

Project 1 of the media/IPTV work. Project 2 (live IPTV channels with per-class playback: native hospitality-TV player or appliance HLS stream) gets its own design after this one is built.

## Why

Hotels want their own content on the room TVs: a welcome video, hotel and spa promos, background music, posters, and documents such as the room directory or the restaurant menu as a PDF. Today the console only stores image **links** (`MediaGallery`, URLs only, no uploads) and the Operations menu has an empty "VoD playlists" placeholder. Nonius offers a media library; ours should be simpler to run (upload, put in a playlist, add a tile), safer (files checked, never served as something else), and keep working without internet because everything lives on the appliance.

## Goals

- **Upload** videos, music, images (posters) and PDFs from the console, with progress and resume after a dropped connection. Large videos (up to 4 GB a file) work.
- **Check every file by its contents**, not its name, and accept only formats hotel TVs play without conversion:
  - video: MP4 with H.264 video (AAC or no audio);
  - audio: MP3, or AAC in M4A/ADTS;
  - image: JPEG, PNG, WebP;
  - document: PDF.
- **Library screen** in the console: list, search, filter by kind, rename, add a description, pick a poster image for a video, delete (refused while in use, saying where), and see used and free storage.
- **Playlists**: ordered lists of videos or of tracks, named by staff.
- **New TV tiles** in the class tile builder, chosen like Menus picks menus:
  - **Videos** — picks video playlists; the guest browses posters and plays a video.
  - **Music** — picks audio playlists; the guest plays a playlist (in order or shuffled).
  - **Documents** — picks PDFs; the guest reads page by page.
  - The existing **Gallery** tile can now use uploaded images as well as links.
- **Theme video background**: a theme may use a library video as a muted, looping background for the TV home, falling back to its background image.
- **Remote-friendly players**: OK plays/pauses, left/right seeks 10 s (videos) or changes track (music), up/down moves through lists, Back returns. PDFs: left/right turns pages, up/down scrolls.

## Non-goals (v1)

- Transcoding or converting files (no ffmpeg). Files in other formats are refused with a plain message on how to export them.
- Paid movies, rentals, billing to the room, DRM.
- Music that keeps playing after the guest leaves the Music screen.
- Per-guest history, "continue watching", subtitles.
- Storing media anywhere other than the appliance (no cloud store, no MinIO).

## Anti-goals

- A file is never served as a type it isn't: the type comes from the content check, not from the upload's name or the browser's claim.
- Never accept SVG, HTML or any format that can run script.
- An upload can never fill the disk: uploads that would leave less than 2 GB free are refused before they start.
- Deleting a file in use must not leave a broken tile or theme.
- No guest data in the library or its logs.

## Approaches considered

- **Chosen: files on the appliance, served by the backend.** No new service; works offline; backing up is "back up the media folder".
- **Separate file store (MinIO).** Scales across servers, but another service to run and secure on every appliance. Overkill for one hotel. Rejected.
- **Link-only library (today's model).** Hotels would need their own web hosting, and nothing works offline. Rejected.

## Decided with the owner

- Option 1 (hotel's own library) first, then live channels.
- Files stay on the appliance; no transcoding; MP4 (H.264) / MP3 / AAC only.

## Builder's calls

- **Storage:** a Docker volume `media` mounted in the backend at `/data/media`; files stored as `<id>.<ext>`, never under the uploaded name. Same volume in dev compose and in the appliance compose.
- **Appliance disk:** the appliance's persistence partition is only 4 GB today. On first boot the OS image grows it to fill the disk (grow the partition and the ext4 filesystem online). Checked with the existing QEMU test on a larger virtual disk.
- **Free-space guard:** the backend checks free space (statfs) when an upload starts and at each chunk; it refuses when the upload would leave less than 2 GB free. The console shows used and free space.
- **Database:** extend the existing `MediaGallery` table rather than add a second media table: `type` becomes the kind (`IMAGE`, `VIDEO`, `AUDIO`, `PDF`); add `fileName`, `mime`, `bytes`, `posterId`, and a flag for uploaded vs. link. Existing link rows keep working. New table `MediaPlaylist` (`id`, `name`, `kind` VIDEO|AUDIO, ordered item ids).
- **Uploads:** chunked and resumable. Start (name, size) → id; send 8 MB chunks with their offset; ask how much arrived to resume; finish → content check → item appears in the library. Unfinished uploads are removed after 24 h. Chunks use a raw-bytes body, so no multipart library is needed.
- **Content check:** by magic bytes; for MP4 the `moov` box is read to confirm an H.264 (`avc1`) video track — HEVC and others are refused with "This video isn't H.264. Export it as MP4 (H.264, AAC) and upload again."
- **Serving:** `GET /media/files/:id` for active items, public on the TV network like the other TV endpoints (ids are unguessable). Supports HTTP range requests (seeking), sends the stored type, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox` so a PDF opened directly can't run script.
- **PDFs on the TV:** rendered page by page in the TV app with pdf.js (TV browsers don't show PDFs themselves).
- **Tiles:** new tile types `videos`, `music`, `documents`; `items` holds playlist ids (videos, music) or PDF ids (documents), or `"all"`. Theme JSON gains `backgroundVideoId` (optional).
- **Delete in use:** refused with where it is used (playlist, tile in a class, theme), the same way themes in use are refused today.
- **Console placement:** Guest content → **Media library** (with Playlists inside it), permission `content.manage`. The empty "VoD playlists" placeholder in Operations is removed; the "IPTV and radio" placeholder stays for project 2.
- **Audit:** every change is logged by the existing audit hook.

### Settled after the builder check (builder's calls)

- **Links vs. uploads:** existing link rows stay images and keep working in the Gallery tile. Videos, Music, Documents, playlists and theme backgrounds use **uploaded files only**; pickers show only uploads of the right kind. The migration sets every existing row's kind to `IMAGE` and marks it as a link.
- **Video limits:** any MP4 with an H.264 track is accepted. The console **warns, but doesn't refuse**, when a file is above 1080p or not prepared for streaming (`moov` after `mdat`): "This may stutter on some TVs — export at 1080p with 'fast start' for best results."
- **Upload sign-in:** chunk requests use the staff member's normal session (12 h today), which outlasts a 4 GB upload on the LAN. If the session ends, the upload resumes after signing in again. Anyone with `content.manage` can resume or cancel any upload; the library lists unfinished uploads.
- **Free space:** an upload's declared size is reserved when it starts, so two large uploads can't both pass the guard. The 2 GB margin applies to every upload, images included. The size is fixed at start: extra bytes are refused.
- **References:**
  - `items: "all"` on Videos or Music means all playlists of that kind. On Documents, it means every PDF.
  - A video's poster image counts as in use.
  - An item may be in several playlists, but only once in each.
  - Images picked by a Gallery tile count as in use. `"all"` on a tile never blocks a delete.
- **Appliances already installed:** the grow step runs on **every boot** and does nothing once the partition fills the disk. An appliance updated to the new image therefore grows on its next boot, with no separate migration. The new compose (with the `media` volume) ships with that same image update. On a small disk, the free-space guard and the storage display keep it safe.
- **Network path:** no proxy sits between the TVs or console and the backend (both call port 4000 directly), so chunk size and range requests depend only on the backend's own limits. The upload route raises its body limit to fit one 8 MB chunk.

## Testing

- Backend: content check for each accepted format and for refused ones (HEVC MP4, SVG, HTML renamed `.mp4`, truncated files); chunk offsets, resume, wrong offset, oversize, free-space refusal, expiry of unfinished uploads; range requests (first bytes, middle, end, invalid range); headers on served files; delete refused while in use; playlists; tile and theme validation; permissions on staff routes.
- TV: Videos, Music and Documents screens render and respond to the remote keys; empty states; theme video background falls back to the image when the video fails.
- Console: type-check and build; browser check of uploading a video, building a playlist, adding the Videos tile and playing it on the TV app.
- Appliance: QEMU boot on a disk larger than the image shows the persistence partition grown.

## Left open

- Real hospitality-TV browsers (LG, Samsung) may have their own limits on video bitrate or PDF rendering speed; checked on site.
- Backups of the media folder belong to the deferred backups work.
