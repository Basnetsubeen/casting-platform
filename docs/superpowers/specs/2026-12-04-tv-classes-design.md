# TV classes, themes and clones — design

Date: 2026-12-04. Status: awaiting approval (builder check done).

## Why

Today every TV shows the same home screen, set up as raw code text under "Landing and TV shell", and most of its tiles go nowhere. Content staff create in the console (services, events, custom pages, announcements, the photo gallery) mostly never reaches guests. The hotel wants one place to choose exactly what each kind of space shows — guest rooms, conference rooms, suites — with its own look, and to make new variations by copying an existing one. Reference benchmark: Nonius TV's classes, themes and menu builder; ours must not copy it and should be easier and safer (live preview, draft and publish, per-room and per-TV changes).

## What exists today

- `HotelLandingPage` (one row) holds hotel name, colours, background images, clock and weather switches, and `tvNavItems` JSON edited as text in `cms/app/LandingEditor.tsx`.
- `tv-landing` shows the TV home (`?view=tv&room=101`, `TvHomeView.tsx`) with tiles from `tvNavItems` or a hard-coded default (Radio, TV, Cast, Menus, Connect, Concierge). Only Menus (`?view=menus`) and Cast do anything; custom pages have a view (`CustomPageView.tsx`).
- Content tables and public GET routes exist: `HotelMenu`/`MenuItemEntry` (`/api/menus`), `HotelService` (`/api/services`), `Schedule` (`/api/schedules`), `CustomPage` (`/api/pages`), `Announcement` (`/api/announcements`), `MediaGallery` (`/api/media`). Editing needs `content.manage`.
- TVs are known to device-manager (`Device` with `id` and optional `roomNumber`). A TV page identifies itself only by `?room=`.
- The welcome line comes from `GET /api/rooms/:n/guest-experience` (guest names are withheld from guest Wi-Fi).

## Goals

- **Themes**: the look — colour set, background image, logo, font (from a fixed list), tile style. Create, edit, duplicate, delete (not while in use).
- **Classes**: what a group of TVs shows — one theme; the home tiles and their order; for each tile which items it shows ("all active items" or "only these"); welcome line on/off; clock and weather on/off; announcements banner on/off. Create, edit, duplicate (clone), delete (not while assigned).
- **Assignment, as a group and one by one**:
  - Group: give many rooms one class at once — a range (101–450), a floor (rooms whose number starts with a given prefix), or ticked rooms.
  - One room: set that room's class; it beats any group action done earlier because it is simply the room's value.
  - One TV: for TVs registered in device-manager, a per-TV class beats the room's class. The TV must open its page with `&tv=<device id>` for this to apply; the console shows each TV's link.
  - Nothing assigned → the default class. Exactly one class is the default.
- **Draft and publish**: edits to a class or theme are a draft with a live preview; TVs change only when staff press Publish. Publishing a theme updates every class that uses it. "Discard draft" returns to the published version.
- **Console screen** under Guest content: classes and themes list, the tile builder (available content → this class's menu, drag to order, pick items per tile), live TV preview, Publish with the number of TVs affected, and a room-assignment view.
- **Existing setup carries over**: on migration, today's settings become the default class "Guest room" and the theme "Classic", already published. The look (colours, background, logo) stays the same. Tiles (hotel's decision): Cast and Menus carry over; Connect becomes the Wi-Fi tile and Concierge the Services tile ("all active"), so they now open real screens; Radio and TV are left out until those features exist. Custom `tvNavItems` entries map by their `view`/`icon` where they match a tile type (`menus`, `cast`, `link`→wifi, `concierge`→services); anything else is dropped and listed in the migration log.

## Non-goals (v1)

- Live TV, Radio, Videos (VoD) and Weather & flights tiles: they are added when those features are built (next on the roadmap). The tile list is designed so they slot in.
- Media uploads (themes take image URLs for now; uploads come with the media feature).
- Scheduling (a class that changes at certain times), per-language classes, guest-chosen themes.
- More than one property.

## Anti-goals

- A half-edited menu must never appear on TVs.
- A backend blip must never blank a TV: the TV keeps showing the last good home screen.
- Deleting a theme or class that is in use must not leave TVs with nothing; it is refused with the reason.
- No guest names in the new home-screen API (the welcome line keeps coming from guest-experience).

## Approaches considered

1. **Database records for themes, classes and assignments** — chosen. Rooms and TVs point at classes; the backend resolves which class a TV gets. Clean duplicates, bulk assignment, draft/publish and validation.
2. Everything in the landing-page settings blob — quickest, but no real links, fragile bulk edits, concurrent edits overwrite each other.
3. Push each TV's setup through device-manager — leaves out browser-based TVs and adds a push delay.

## Design

### Data (Prisma migration)

- `TvTheme`: id, name (unique), `draft` Json, `published` Json, publishedAt, timestamps. Theme JSON: `{ colors: {primary, secondary, tertiary, quaternary, text}, backgroundImageUrl?, logoUrl?, font: "classic" | "modern" | "rounded", tileStyle: "rounded" | "square" | "pill" }`.
- `TvClass`: id, name (unique), isDefault Boolean, `draft` Json, `published` Json, publishedAt, timestamps. Class JSON: `{ themeId, showWelcome, showClock, showWeather, showAnnouncements, tiles: Tile[] }`.
- `Tile`: `{ id, type, label, icon, highlight?, items: "all" | string[] }` (items only for types that have items; `page` tiles hold exactly one page id).
- Tile types v1: `cast`, `menus`, `services`, `events`, `page`, `gallery`, `wifi`. Reserved for later: `live-tv`, `radio`, `vod`, `weather`.
- `Room.tvClassId` (nullable, `onDelete: Restrict`).
- `TvOverride`: deviceId (unique), tvClassId, timestamps.
- Draft and published are both full JSON values, validated with zod on every write; publish copies draft → published after re-validating that referenced theme/items exist (missing picked items are dropped with a warning shown to staff).

### Backend routes

- Public: `GET /api/tv/home?room=101[&tv=<deviceId>]` → resolved published class + its published theme + the tile items' public data (only active items; picked items in the chosen order). Resolution order: TV override → room's class → default class. Unknown room → default class. Short cache headers; the TV polls every 30 s like today.
- Staff (`content.manage`): CRUD for themes and classes (`/api/tv/themes`, `/api/tv/classes`), `POST …/:id/duplicate`, `POST …/:id/publish`, `POST …/:id/discard`, `PUT /api/tv/classes/:id/default`.
- Staff preview: `GET /api/tv/preview?class=<id>` returns the draft resolved the same way; the console preview uses it.
- Assignment (`content.manage`): `PUT /api/tv/assignments/rooms` `{ roomNumbers: string[], tvClassId | null }` (bulk; null = back to default); `PUT /api/tv/assignments/tvs/:deviceId` `{ tvClassId | null }`. `GET /api/tv/assignments` lists rooms with their class and TV overrides.
- Every publish, delete and bulk assignment is written to the audit log.

### TV (tv-landing)

- The TV home loads `/api/tv/home` instead of building tiles from `tvNavItems`; applies the theme (colours, background, logo, font, tile style) through CSS variables.
- New TV views for tiles that lack one: services, events, gallery, Wi-Fi info. Menus and page views are reused; they show only the class's picked items.
- Announcements banner when the class turns it on (active, in date range).
- Keeps its last good data on errors (existing `useLiveData` behaviour). Remote-control (arrow keys) navigation works on every new view.
- The existing `/api/landing-page` keeps working for everything else (hotel name, portal, pairing page).

### Console (cms)

- **Guest content → TV home** replaces the raw JSON editor for tiles (the landing editor keeps hotel-wide fields such as hotel name).
- Left: classes (with TV count and "Default" badge) and themes, each with New, Duplicate, Delete.
- Class editor: theme picker; tile builder (available tile types → current tiles, drag or move up/down, rename, icon, highlight); per tile an item picker ("All active" or tick items, reorder); switches for welcome, clock, weather, announcements. Unpublished changes badge, Publish ("Publish to N TVs"), Discard draft.
- Theme editor: colour pickers, image URLs, font and tile style choices, contrast warning when text on tiles is hard to read.
- Live preview of the TV home for the draft, at TV proportions.
- Assignments view: rooms table (filter, tick many, range/prefix select) with "Set class…"; TVs from device-manager with per-TV class and the TV link to copy.
- Keyboard accessible; drag has button alternatives.

### Details settled after the builder check (designer's calls)

- **TVs and per-TV overrides.** `TvOverride.deviceId` is a plain string (device-manager owns devices; no foreign key). The console lists TVs through the existing backend relay `/api/dm/*`. An override whose device no longer exists is harmless (no TV asks for it); the assignments view shows it as "TV no longer registered" with Remove.
- **What the counts mean.** The console counts **rooms**, not TVs: a class's count is the active rooms whose class resolves to it (room's class, or default when unset), plus TV overrides pointing to it. Publish says "Publish to N rooms". Deleting a class is refused while it is the default, any room has it, or any TV override has it.
- **Relation direction.** `Room.tvClassId → TvClass` with `onDelete: Restrict` means a class can't be deleted while rooms use it. Deleting a room is unaffected. `TvOverride.tvClassId → TvClass` is also Restrict.
- **Theme publish vs class publish.** A TV uses its class's *published* `themeId` and that theme's *published* JSON. The console preview of a class draft shows the draft of its theme, labelled "Preview includes unpublished theme changes" when the theme has a draft.
- **Public data.** `/api/tv/home` is public like `/api/menus`: it reveals only published content and a class name, never guest data. `/api/tv/preview` and every staff route need `content.manage`.
- **Items gone after publish.** A picked item later deactivated or deleted is skipped on the TV; a tile left with no items is hidden on the TV, and the console shows a warning on that tile. A `page` tile whose page is gone is hidden the same way. "All active" works for every item type.
- **Concurrent edits.** Themes and classes carry a `version` integer. Saves send the version they edited; a mismatch returns 409 "Someone else changed this — reload". No silent overwrites.
- **Bulk selection rules.** Ranges (101–450) apply only to room numbers that are all digits, compared as numbers. Prefix ("3" for floor 3, "PH") matches the start of the room number as text. Ticking works for any room.
- **Other screens keep their own settings.** The TV home uses the class theme; the pairing page and Wi-Fi portal keep using the hotel-wide landing settings and portal design as today.

## Testing

- Backend: class resolution order (TV → room → default; unknown room; deleted assignment), publish/discard, duplicate copies draft and published, delete refused while in use, bulk assignment, validation of tile JSON, picked items missing at publish, public endpoint returns only published data and active items, permissions on every staff route, migration of current settings.
- tv-landing: theme applied; tiles from the API; each new view renders picked items; last good data kept on error.
- Console: type-check; browser check of create → duplicate → edit → preview → publish → TV changes; bulk assign a room range.

## Left to the builder

- Exact visual styling of the console builder and new TV views (follow the existing console and TV styles; no copying of the reference product).
- How the console preview renders (an iframe of tv-landing in a preview mode, or a console-side renderer), as long as it shows the draft at TV proportions.
- Icon set for tiles (reuse `NavIcon`; add icons as needed).
- Font list mapping to actual font stacks available offline on the appliance.
