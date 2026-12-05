# TV classes, themes and clones Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff choose, per class of room or TV, which content the TV home screen shows and how it looks; TVs resolve their class (TV → room → default) and show only published content.

**Architecture:** A new backend module `backend/src/tv/` owns the data (Prisma `TvTheme`, `TvClass`, `TvOverride`, `Room.tvClassId`), pure logic (validation, resolution, building the home payload, migrating the old nav) and the routes. tv-landing reads one public endpoint, `GET /api/tv/home`, and gains views for the new tile types. The console gets a "TV home" screen (classes, themes, tile builder, live preview through the real TV renderer in an iframe) and an assignments screen.

**Tech Stack:** Fastify 4 + zod + Prisma (Postgres) + vitest in `backend/`; React 18 + Vite + vitest/testing-library in `tv-landing/`; Next.js 14 in `cms/` (no test runner: type-check plus a browser check).

**Spec:** `docs/superpowers/specs/2026-12-04-tv-classes-design.md`

## Global Constraints

- Guest screens are English only. No guest names in `/api/tv/home` (the welcome line keeps coming from `/api/rooms/:n/guest-experience`).
- Every staff route needs `content.manage`; `/api/tv/home` is public and returns only published classes/themes and active items.
- Tile types v1: `cast`, `menus`, `services`, `events`, `page`, `gallery`, `wifi`. Fonts: `classic` | `modern` | `rounded`. Tile styles: `rounded` | `square` | `pill`.
- Resolution order: TV override → room's class → default class; unknown room → default. A class with no published version is skipped at each level.
- Saves carry the `version` they edited; a mismatch returns 409 with message `Someone else changed this — reload`.
- Deleting a class is refused (409) while it is the default, any room has it, or any TV override has it. Deleting a theme is refused while any class's draft or published value uses it.
- Ranges apply only to all-digit room numbers, compared as numbers; a prefix matches the start of the room number as text.
- The TV keeps showing its last good home screen on errors (existing `useLiveData`).
- Fonts ship with the app (no network fonts): `classic` → Newsreader, `modern` → DM Sans, `rounded` → `ui-rounded, "SF Pro Rounded", system-ui, sans-serif`.
- Don't copy the reference product's look. Follow existing console and TV styles.
- Audit: every non-GET staff call is already written to the audit log by `registerAudit` (`backend/src/audit.ts`); nothing extra to add.
- Backend shell: `export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/Users/subinbasnet/.nvm/versions/node/v24.22.3/bin` before npm/npx (the `/usr/local/bin` binaries are Intel-only).

## Review Focus

1. A class is assigned to rooms but was never published → those TVs must show the default class, not an empty screen (Task 3 test `skips a class with no published version`).
2. A picked item is later deleted or deactivated → skipped; a tile left empty is hidden on the TV (Task 3 test `hides a tile whose picked items are all gone`).
3. Two staff edit the same class → the second save gets 409, nothing overwritten (Task 4 test `rejects a stale version`).
4. A range like `101–450` with rooms `PH1` and `0101` present → `PH1` untouched, `0101` counted as 101 (Task 5 test `range ignores non-digit rooms`).
5. Backend unreachable or `/api/tv/home` 500s after the TV loaded once → TV keeps the last screen (Task 6 test `keeps the last home on a failed refresh`).

---

## File structure

| File | Responsibility |
|---|---|
| `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261208120000_tv_classes/migration.sql` | Tables and `Room.tvClassId` |
| `backend/src/tv/schema.ts` | zod schemas + TS types for theme JSON, class JSON, tiles |
| `backend/src/tv/migrate.ts` | `navToTiles` and `seedDefaults` (old landing settings → first theme/class) |
| `backend/src/tv/store.ts` | `TvStore` interface, `MemoryTvStore`, `PrismaTvStore` |
| `backend/src/tv/resolve.ts` | `resolveClassId`, `buildHome` (pure) |
| `backend/src/tv/routes.ts` | `registerTvRoutes(app)` — all `/api/tv/*` routes |
| `tv-landing/src/types/tvHome.ts` | `TvHome`, `HomeTile` types (mirror of backend payload) |
| `tv-landing/src/utils/theme.ts` | `themeVars(theme)` → CSS variables |
| `tv-landing/src/views/TvHomeView.tsx` | Rewritten to render a `TvHome` |
| `tv-landing/src/views/TileListView.tsx` | Services, events, gallery lists; `WifiView` |
| `cms/app/components/tv/*` | `TvHomePanel`, `ClassEditor`, `ThemeEditor`, `TvPreview`, `AssignmentsPanel`, `types.ts` |

---

### Task 1: Data model, schemas and the old-nav migration

**Files:**
- Modify: `backend/prisma/schema.prisma` (add models; add `tvClassId` + relation on `Room`)
- Create: `backend/prisma/migrations/20261208120000_tv_classes/migration.sql`
- Create: `backend/src/tv/schema.ts`, `backend/src/tv/migrate.ts`
- Test: `backend/test/tv-schema.test.ts`, `backend/test/tv-migrate.test.ts`

**Interfaces:**
- Produces:
  - Prisma models `TvTheme { id, name @unique, version Int @default(1), draft Json, published Json?, publishedAt DateTime?, createdAt, updatedAt }`, `TvClass { same + isDefault Boolean @default(false), rooms Room[], overrides TvOverride[] }`, `TvOverride { id, deviceId String @unique, tvClassId, tvClass @relation(onDelete: Restrict), createdAt, updatedAt }`, `Room.tvClassId String?` with `tvClass TvClass? @relation(onDelete: Restrict)`.
  - `schema.ts`: `TILE_TYPES`, `FONTS`, `TILE_STYLES` (const arrays); `themeJson`, `tileSchema`, `classJson` (zod); types `ThemeJson`, `Tile`, `TileType`, `ClassJson`.
  - `Tile = { id: string; type: TileType; label: string; icon: string; highlight?: boolean; items: "all" | string[]; wifi?: { networkName: string; note?: string } }`.
  - `ThemeJson = { colors: { primary; secondary; tertiary; quaternary; text: string }; backgroundImageUrl?: string | null; logoUrl?: string | null; font: Font; tileStyle: TileStyle }`.
  - `ClassJson = { themeId: string; showWelcome: boolean; showClock: boolean; showWeather: boolean; showAnnouncements: boolean; tiles: Tile[] }`.
  - `navToTiles(nav: unknown): { tiles: Tile[]; dropped: string[] }`.
  - `seedDefaults(landing: LandingSeed): { theme: { name: "Classic"; json: ThemeJson }; cls: { name: "Guest room"; json: Omit<ClassJson, "themeId"> }; dropped: string[] }` where `LandingSeed = { primaryColor; secondaryColor; tertiaryColor; quaternaryColor: string; logoUrl?: string | null; backgroundImageUrl?: string | null; tvBackgroundImageUrl?: string | null; showDateTime: boolean; showTemperature: boolean; tvNavItems: unknown }`.

- [ ] **Step 1: Write failing schema tests** (`tv-schema.test.ts`)

```ts
it("accepts a valid class", () => {
  expect(classJson.safeParse({ themeId: "t1", showWelcome: true, showClock: true, showWeather: false, showAnnouncements: true,
    tiles: [{ id: "a", type: "menus", label: "Menus", icon: "menus", items: "all" }] }).success).toBe(true);
});
it("rejects an unknown tile type", () => { /* type: "radio" → success false */ });
it("needs exactly one page id on a page tile", () => { /* items "all" → false; ["p1","p2"] → false; ["p1"] → true */ });
it("needs networkName on a wifi tile", () => { /* wifi tile without wifi → false */ });
it("rejects duplicate tile ids", () => { /* two tiles id "a" → false */ });
it("caps tiles at 12 and labels at 24 chars", () => { /* 13 tiles → false; label 25 chars → false */ });
it("accepts only #rrggbb colours", () => { /* "red" → false */ });
```

- [ ] **Step 2: Write failing migration tests** (`tv-migrate.test.ts`)

```ts
it("maps the built-in default nav: Wire 2, hide 2", () => {
  const { tiles, dropped } = navToTiles([
    { label: "Radio", icon: "radio" }, { label: "TV", icon: "tv" }, { label: "Cast", icon: "cast", highlight: true },
    { label: "Menus", icon: "menus", view: "menus" }, { label: "Connect", icon: "link" }, { label: "Concierge", icon: "concierge" }]);
  expect(tiles.map((t) => [t.type, t.label, t.items])).toEqual([
    ["cast", "Cast", "all"], ["menus", "Menus", "all"], ["wifi", "Connect", "all"], ["services", "Concierge", "all"]]);
  expect(tiles[0].highlight).toBe(true);
  expect(tiles[2].wifi).toEqual({ networkName: "HotelGuest" });
  expect(dropped).toEqual(["Radio", "TV"]);
});
it("uses the built-in default when nav is empty or not an array", () => { /* null and [] → same 4 tiles as above */ });
it("drops entries it cannot map and keeps their labels", () => { /* { label: "Spa", icon: "spa" } → dropped ["Spa"] */ });
it("builds the Classic theme from the landing colours", () => {
  const s = seedDefaults({ primaryColor: "#8A6A2F", secondaryColor: "#23262B", tertiaryColor: "#CCCC00", quaternaryColor: "#00CC00",
    logoUrl: "/l.png", backgroundImageUrl: "/a.jpg", tvBackgroundImageUrl: "/b.jpg", showDateTime: true, showTemperature: false, tvNavItems: null });
  expect(s.theme.json).toEqual({ colors: { primary: "#8A6A2F", secondary: "#23262B", tertiary: "#CCCC00", quaternary: "#00CC00", text: "#FFFFFF" },
    logoUrl: "/l.png", backgroundImageUrl: "/b.jpg", font: "modern", tileStyle: "rounded" });
  expect(s.cls.json).toMatchObject({ showWelcome: true, showClock: true, showWeather: false, showAnnouncements: false });
});
```

Mapping rule for `navToTiles`: by `view` first, then `icon`: `menus`→menus, `cast`→cast, `link`/`wifi`→wifi (networkName `"HotelGuest"`, the name the existing Wi-Fi instruction uses), `concierge`/`services`→services, `events`/`calendar`→events, `gallery`→gallery. Tile ids `t1`, `t2`… in order. Colours that aren't `#rrggbb` fall back to the Prisma defaults (`#8A6A2F`, `#23262B`, `#CCCC00`, `#00CC00`).

- [ ] **Step 3: Run both tests, expect FAIL** — `cd backend && npx vitest run test/tv-schema.test.ts test/tv-migrate.test.ts` → module not found.
- [ ] **Step 4: Implement `schema.ts` and `migrate.ts`.**
- [ ] **Step 5: Add the Prisma models and write `migration.sql`** with `npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script` against the dev database (or hand-written: three `CREATE TABLE`s, unique indexes on names and `deviceId`, `ALTER TABLE "Room" ADD COLUMN "tvClassId" TEXT` with FK `ON DELETE RESTRICT ON UPDATE CASCADE`). Then `npx prisma generate`.
- [ ] **Step 6: Run tests, expect PASS; `npx tsc --noEmit` clean.**
- [ ] **Step 7: Commit** — `git commit -m "Add TV theme and class data model, schemas and nav migration"`

---

### Task 2: TvStore (memory and Prisma)

**Files:**
- Create: `backend/src/tv/store.ts`
- Test: `backend/test/tv-store.test.ts` (memory store only; Prisma store is covered by the browser check in Task 10)

**Interfaces:**
- Consumes: types from Task 1.
- Produces:

```ts
export class VersionConflict extends Error {}           // message "Someone else changed this — reload"
export class InUse extends Error {}
export type ThemeRow = { id: string; name: string; version: number; draft: ThemeJson; published: ThemeJson | null; publishedAt: Date | null };
export type ClassRow = { id: string; name: string; version: number; isDefault: boolean; draft: ClassJson; published: ClassJson | null; publishedAt: Date | null };
export type RoomAssign = { roomNumber: string; isActive: boolean; tvClassId: string | null };
export type Content = { menus: PublicMenu[]; services: PublicService[]; events: PublicEvent[]; pages: PublicPage[]; gallery: PublicMedia[]; announcements: PublicAnnouncement[] };
export interface TvStore {
  themes(): Promise<ThemeRow[]>;  theme(id: string): Promise<ThemeRow | null>;
  createTheme(name: string, draft: ThemeJson, published?: ThemeJson | null): Promise<ThemeRow>;
  updateTheme(id: string, version: number, patch: Partial<Pick<ThemeRow, "name" | "draft" | "published" | "publishedAt">>): Promise<ThemeRow>;
  deleteTheme(id: string): Promise<void>;
  classes(): Promise<ClassRow[]>;  cls(id: string): Promise<ClassRow | null>;
  createClass(name: string, draft: ClassJson, published?: ClassJson | null): Promise<ClassRow>;
  updateClass(id: string, version: number, patch: Partial<Pick<ClassRow, "name" | "draft" | "published" | "publishedAt">>): Promise<ClassRow>;
  deleteClass(id: string): Promise<void>;
  setDefault(id: string): Promise<void>;                 // clears isDefault on every other class, in one transaction
  rooms(): Promise<RoomAssign[]>;
  setRoomClass(roomNumbers: string[], tvClassId: string | null): Promise<number>;   // returns rows changed
  overrides(): Promise<{ deviceId: string; tvClassId: string }[]>;
  setOverride(deviceId: string, tvClassId: string | null): Promise<void>;          // null deletes
  content(): Promise<Content>;                           // active items only, each list in its existing sortOrder
  landingSeed(): Promise<LandingSeed | null>;
}
```

Public item shapes match what the existing public routes return (`/api/menus` with available items, `/api/services`, `/api/schedules`, `/api/pages` without `content`, `/api/media`, `/api/announcements` in date range). `updateTheme`/`updateClass` bump `version` and throw `VersionConflict` when the stored version differs (Prisma: `updateMany({ where: { id, version }, data: { ...patch, version: { increment: 1 } } })`, count 0 → conflict or not-found). `MemoryTvStore` takes `{ rooms?: RoomAssign[]; content?: Partial<Content>; landing?: LandingSeed }` in its constructor.

- [ ] **Step 1: Write failing tests**

```ts
it("bumps the version on update and rejects a stale one", async () => {
  const s = new MemoryTvStore(); const t = await s.createTheme("A", theme);
  const t2 = await s.updateTheme(t.id, 1, { name: "B" });
  expect(t2.version).toBe(2);
  await expect(s.updateTheme(t.id, 1, { name: "C" })).rejects.toBeInstanceOf(VersionConflict);
});
it("keeps one default class", async () => { /* create a, b; setDefault(a); setDefault(b) → only b.isDefault */ });
it("sets and clears room classes and counts changes", async () => { /* rooms 101,102; setRoomClass(["101","999"], c) → 1 */ });
it("deletes an override with null", async () => { /* setOverride("tv1", c); setOverride("tv1", null) → overrides() [] */ });
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement `MemoryTvStore` and `PrismaTvStore`.** `PrismaTvStore` turns a Prisma FK error on delete (`P2003`) into `InUse`; routes check use counts first, so the FK is only the backstop.
- [ ] **Step 4: Run, expect PASS; type-check clean.**
- [ ] **Step 5: Commit** — `git commit -m "Add TV class and theme store"`

---

### Task 3: Resolution and the home payload

**Files:**
- Create: `backend/src/tv/resolve.ts`
- Test: `backend/test/tv-resolve.test.ts`

**Interfaces:**
- Consumes: Task 1 types, Task 2 `ClassRow`, `ThemeRow`, `Content`, `RoomAssign`.
- Produces:

```ts
export function resolveClass(input: { classes: ClassRow[]; rooms: RoomAssign[]; overrides: { deviceId: string; tvClassId: string }[]; room?: string; tv?: string }): ClassRow | null;
export type HomeTile = { id: string; type: TileType; label: string; icon: string; highlight: boolean; items: unknown[]; wifi?: { networkName: string; note?: string } };
export type TvHome = { className: string; theme: ThemeJson; showWelcome: boolean; showClock: boolean; showWeather: boolean; announcements: PublicAnnouncement[]; tiles: HomeTile[] };
export function buildHome(name: string, cls: ClassJson, theme: ThemeJson, content: Content): TvHome;
export function emptyTiles(cls: ClassJson, content: Content): string[];   // ids of tiles that would be hidden (console warning)
```

`resolveClass` uses only classes with `published` set; it returns the override's class, else the room's class, else the default; `null` only when no default is published. `buildHome` uses `published`-or-draft as the caller passes; picks items in the tile's order (`"all"` → every active item in store order); `cast` and `wifi` tiles have `items: []` and are never hidden; any other tile with zero items is dropped; `announcements` is `[]` unless `showAnnouncements`; `page` items have no `content` (the TV fetches the page by slug).

- [ ] **Step 1: Write failing tests**

```ts
it("prefers the TV override, then the room, then the default", () => { /* three classes, all published */ });
it("uses the default for an unknown room", () => {});
it("skips a class with no published version", () => { /* room 101 → class with published null → default */ });
it("returns null when no default is published", () => {});
it("picks items in the chosen order and skips missing ones", () => {
  // services s1,s2,s3 active; tile items ["s3","gone","s1"] → items ids ["s3","s1"]
});
it("hides a tile whose picked items are all gone", () => { /* items ["gone"] → tile absent; emptyTiles → [id] */ });
it("never hides cast or wifi tiles", () => {});
it("leaves announcements out when the class turns them off", () => {});
```

- [ ] **Step 2: Run, expect FAIL.** - [ ] **Step 3: Implement.** - [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** — `git commit -m "Resolve a TV's class and build its home screen"`

---

### Task 4: Staff routes for themes and classes

**Files:**
- Create: `backend/src/tv/routes.ts` (`registerTvRoutes(app: FastifyInstance)`; reads `app.tv: TvStore` — add the `declare module "fastify"` block here)
- Modify: `backend/src/index.ts` (decorate `app.tv = new PrismaTvStore(prisma)`, call `registerTvRoutes(app)`, call `seedIfEmpty(app.tv, app.log)` after `ready`)
- Modify: `backend/test/route-permissions.test.ts` (scan `tv/routes.ts` too; add every new guarded route to `EXPECTED` with `content.manage`)
- Test: `backend/test/tv-routes.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces (all `content.manage`; JSON bodies validated with Task 1 zod schemas; errors via `reply.code(n).send({ message })` like existing routes):
  - `GET /api/tv/themes` → `ThemeOut[]` = `ThemeRow & { hasDraft: boolean; classes: number }`
  - `POST /api/tv/themes` `{ name, draft }` → 201 `ThemeOut`
  - `PUT /api/tv/themes/:id` `{ version, name?, draft? }` → `ThemeOut`
  - `POST /api/tv/themes/:id/duplicate` → 201 copy named `"<name> copy"` (then `" copy 2"`…), draft and published copied
  - `POST /api/tv/themes/:id/publish` `{ version }` · `POST /api/tv/themes/:id/discard` `{ version }`
  - `DELETE /api/tv/themes/:id` → 204, or 409 `"This theme is used by <names>"`
  - The same seven for `/api/tv/classes`, with `ClassOut = ClassRow & { hasDraft: boolean; rooms: number; warnings: string[] }` (`warnings` = labels of tiles `emptyTiles` would hide, `Tile "<label>" has nothing to show`)
  - `PUT /api/tv/classes/:id/default` → 204; 409 `"Publish this class before making it the default"` if unpublished
  - Class delete 409 messages: `"This is the default class"`, `"<n> rooms use this class"`, `"<n> TVs use this class"`.
  - `seedIfEmpty(store: TvStore, log: FastifyBaseLogger): Promise<void>` — if no class exists, builds from `landingSeed()` (or the Prisma defaults when there is no landing row) via `seedDefaults`, creates both published, makes the class default, logs `dropped` labels at info.
- Rules: `hasDraft` = `draft` deep-differs from `published`. Publish re-validates that `themeId` exists and that picked items exist; missing picked ids are removed from the published copy and listed in the response as `removed: string[]`. A class draft whose `themeId` doesn't exist → 400 `"Pick a theme"`. Duplicate names → 409 `"A class with that name exists"`. Counts: a class's `rooms` = active rooms with that `tvClassId` + (if default) active rooms with `null`, plus overrides pointing at it.

- [ ] **Step 1: Write failing tests** (memory store via `buildTestApp(a => { a.decorate("tv", store); registerTvRoutes(a); })`)

```ts
it("needs content.manage on every staff route", async () => { /* VIEWER → 403 on GET /api/tv/classes and POST /api/tv/themes */ });
it("creates, edits and publishes a class", async () => { /* publish → published equals draft, hasDraft false */ });
it("rejects a stale version", async () => { /* PUT with version 1 twice → second 409 "Someone else changed this — reload" */ });
it("duplicates a class with draft and published", async () => { /* name "Guest room copy" */ });
it("discards a draft back to published", async () => {});
it("refuses to delete the default or an assigned class", async () => {});
it("refuses to delete a theme in use", async () => {});
it("drops missing picked items at publish and reports them", async () => {});
it("won't make an unpublished class the default", async () => {});
it("seeds Classic and Guest room once", async () => { /* seedIfEmpty twice → 1 class, isDefault, published */ });
```

- [ ] **Step 2: Run, expect FAIL.** - [ ] **Step 3: Implement routes, wire in `index.ts`, update `route-permissions.test.ts`.**
- [ ] **Step 4: Run `npx vitest run` (whole backend suite), expect PASS; `npx tsc --noEmit` clean.**
- [ ] **Step 5: Commit** — `git commit -m "Add staff routes for TV themes and classes"`

---

### Task 5: Assignments, public home and preview routes

**Files:**
- Modify: `backend/src/tv/routes.ts`, `backend/test/route-permissions.test.ts`
- Test: `backend/test/tv-assign.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces:
  - `GET /api/tv/home?room=&tv=` (public) → `TvHome` from published class + its published theme; 503 `"TV home not set up"` when `resolveClass` is null or the theme has no published version. Header `Cache-Control: no-store`.
  - `GET /api/tv/preview?class=<id>` (`content.manage`) → `TvHome & { themeHasDraft: boolean }` built from the class draft and its theme's draft; 404 unknown class.
  - `GET /api/tv/assignments` (`content.manage`) → `{ rooms: { roomNumber; isActive; tvClassId }[]; overrides: { deviceId; tvClassId }[] }`.
  - `PUT /api/tv/assignments/rooms` (`content.manage`) body `{ select: { roomNumbers: string[] } | { from: number; to: number } | { prefix: string }; tvClassId: string | null }` → `{ updated: number }`; 400 if the class doesn't exist. (Ruling: the server does range/prefix selection so it is tested once; the spec's `roomNumbers` form stays.)
  - `PUT /api/tv/assignments/tvs/:deviceId` (`content.manage`) `{ tvClassId: string | null }` → 204. `deviceId` 1–128 chars of `[A-Za-z0-9._:-]`.
  - `export function selectRooms(rooms: RoomAssign[], select): string[]` (pure, exported for the test).

- [ ] **Step 1: Write failing tests**

```ts
it("serves the room's published class without auth", async () => {});
it("an override beats the room", async () => { /* ?room=101&tv=tv1 */ });
it("returns 503 before anything is published", async () => {});
it("never exposes drafts on the public route", async () => { /* edit draft label → /home still old label */ });
it("preview shows the draft and flags a theme draft", async () => {});
it("preview needs content.manage", async () => {});
it("range ignores non-digit rooms", () => {
  expect(selectRooms(rooms(["0101", "102", "451", "PH1"]), { from: 101, to: 450 })).toEqual(["0101", "102"]);
});
it("prefix matches the start as text", () => { /* prefix "PH" → ["PH1"]; prefix "1" → ["102"] not "0101" */ });
it("bulk-assigns and resets to default with null", async () => {});
it("rejects a bad device id", async () => { /* "../x" → 400 */ });
```

- [ ] **Step 2: Run, expect FAIL.** - [ ] **Step 3: Implement.** - [ ] **Step 4: Whole backend suite PASS; type-check clean.**
- [ ] **Step 5: Commit** — `git commit -m "Add TV assignments, public home and preview routes"`

---

### Task 6: TV home renders from `/api/tv/home`

**Files:**
- Create: `tv-landing/src/types/tvHome.ts` (copy of `TvHome`, `HomeTile`, `ThemeJson` and public item types), `tv-landing/src/utils/theme.ts`
- Modify: `tv-landing/src/App.tsx`, `tv-landing/src/views/TvHomeView.tsx`, `tv-landing/src/app.css`, `tv-landing/src/components/NavIcons.tsx` (icons `services`, `events`, `gallery`, `wifi`, `page`)
- Test: `tv-landing/src/__tests__/TvHomeView.test.tsx`

**Interfaces:**
- Consumes: Task 5 payload.
- Produces:
  - `themeVars(t: ThemeJson): Record<string, string>` → `--tv-primary`, `--tv-secondary`, `--tv-tertiary`, `--tv-quaternary`, `--tv-text`, `--tv-font`, `--tv-tile-radius` (`rounded` 12px, `square` 0, `pill` 999px).
  - `tileHref(tile: HomeTile, room: string, tv: string | null): string` — `cast` → `?room=<room>` (the casting screen), `menus|services|events|gallery|wifi` → `?view=<type>&room=…&tile=<id>`, `page` → `?view=page&slug=<slug>&room=…`; `&tv=` appended when set.
  - `TvHomeView` props: `{ home: TvHome; landing: LandingPageData; roomNumber: string; guestExperience: GuestExperience | null; tv: string | null }`. The hotel name, weather text and remote hint still come from `landing`.
  - `App.tsx`: reads `tv` param; `home = useLiveData(() => getJson<TvHome>(…/api/tv/home?room=&tv=), 30_000, [room, tv])` for `view` in `tv|menus|services|events|gallery|wifi`. When `?preview=1`, it renders from the latest `postMessage` whose `event.source === window.parent` and `data.type === "tv-preview"` (payload `data.home: TvHome`) instead of fetching.

- [ ] **Step 1: Write failing tests**

```ts
it("shows the class's tiles in order with links", () => { /* render TvHomeView; links text ["Cast","Menus","Connect"] */ });
it("applies the theme as CSS variables", () => { /* container style --tv-primary === "#123456" */ });
it("hides the welcome line, clock and weather when the class turns them off", () => {});
it("shows the announcements banner", () => {});
it("keeps the last home on a failed refresh", async () => {
  // App with fetch mock: first /api/tv/home OK, then 500 → tile labels still shown after the refresh timer
});
it("renders a preview from the parent window's message", () => {});
```

- [ ] **Step 2: Run `cd tv-landing && npx vitest run`, expect FAIL.** - [ ] **Step 3: Implement** (remove `DEFAULT_NAV`; the "Dining & menus" call-to-action shows only when the class has a menus tile and links to it). Arrow-key navigation: tiles are `<a>` elements in DOM order, so focus moves with the TV's arrow keys; add `:focus-visible` styles using `--tv-primary`.
- [ ] **Step 4: Run, expect PASS; `npx tsc --noEmit` clean.**
- [ ] **Step 5: Commit** — `git commit -m "Render the TV home from the room's class and theme"`

---

### Task 7: TV views for each tile type

**Files:**
- Create: `tv-landing/src/views/TileListView.tsx` (`ServicesView`, `EventsView`, `GalleryView`, `WifiView`)
- Modify: `tv-landing/src/App.tsx`, `tv-landing/src/views/MenusView.tsx` (take `menus` from the tile instead of `/api/menus`), `tv-landing/src/app.css`
- Test: `tv-landing/src/__tests__/TileListView.test.tsx`

**Interfaces:**
- Consumes: `HomeTile.items` per type from Task 6 types; `themeVars`.
- Produces: each view takes `{ tile: HomeTile; theme: ThemeJson; roomNumber: string; tv: string | null }`, shows a header with "Back" (`?view=tv&room=…`) and the tile label. `App.tsx` finds the tile by `tile` param in `home.data.tiles`; a missing tile (unpublished since) sends the guest back to the home view.
  - Services: name, hours, phone, description. Events: title, start time (`en-US`, e.g. `Fri, Dec 5 · 7:00 PM`), location; past events (end or start before now) left out. Gallery: image grid (`type === "IMAGE"` only; videos wait for the media feature). Wi-Fi: network name large, note, and the line `Open any web page to sign in.`
  - `/api/menus` is no longer fetched by the TV.

- [ ] **Step 1: Write failing tests**

```ts
it("lists only the tile's services", () => {});
it("leaves out past events", () => {});
it("shows the Wi-Fi network name and sign-in line", () => {});
it("shows only images in the gallery", () => {});
it("menus view shows the tile's menus only", () => {});
it("returns home when the tile no longer exists", () => {});
```

- [ ] **Step 2: Run, expect FAIL.** - [ ] **Step 3: Implement.** - [ ] **Step 4: Run, expect PASS; type-check clean.**
- [ ] **Step 5: Commit** — `git commit -m "Add TV views for services, events, gallery and Wi-Fi"`

---

### Task 8: Console — TV home builder (classes, themes, preview)

**Files:**
- Create: `cms/app/components/tv/types.ts` (mirror of `ThemeOut`, `ClassOut`, `Tile`, `TvHome`), `TvHomePanel.tsx`, `ClassEditor.tsx`, `ThemeEditor.tsx`, `TvPreview.tsx`
- Modify: `cms/app/components/ManagementApp.tsx` (nav: replace `landing` item label with `"Landing page"`; add `{ id: "tv-home", label: "TV home", icon: "home", perm: "content.manage" }` and `{ id: "tv-assign", label: "TV assignments", icon: "list", perm: "content.manage" }` under "Content and media"), `cms/app/LandingEditor.tsx` (remove the raw `tvNavItems` JSON field and say "TV tiles moved to TV home")

**Interfaces:**
- Consumes: Task 4/5 routes via `api<T>(token, path, init)` from `cms/app/lib/api.ts`; content lists via existing `GET /api/admin/menus`, `/api/services`, `/api/schedules`, `/api/admin/pages`, `/api/media`.
- Produces: `TvHomePanel({ token })` — left column: Classes (name, `N rooms`, "Default" badge, "Draft" badge) and Themes, each with New / Duplicate / Delete (delete asks `confirm()`; shows the server's 409 message). Right: `ClassEditor` or `ThemeEditor` for the selection.
  - `ClassEditor`: name, theme picker, switches (Welcome line, Clock, Weather, Announcements banner), tile list with Up/Down buttons (and drag), label, icon picker, highlight, per-tile item picker ("All active" or ticked items, reorder with Up/Down), Wi-Fi tile fields (network name, note), "Add tile" menu of the seven types (a `page` tile asks which page). Save sends `version`; on 409 shows the message with a "Reload" button. Warnings from `ClassOut.warnings` show by their tiles. Buttons: Save draft, `Publish to N rooms`, Discard draft (only when `hasDraft`), Make default.
  - `ThemeEditor`: colour inputs for the five colours, logo and background image URLs, font select, tile style select, contrast warning when `text` on `primary` is below 4.5:1 (`Text on tiles may be hard to read`), Save / Publish / Discard.
  - `TvPreview({ home })`: an `<iframe src={`${tvAppOrigin}/?view=tv&room=101&preview=1`}>` at 16:9, scaled to the panel width; posts `{ type: "tv-preview", home }` to the iframe on load and whenever `home` changes. Shows "Preview includes unpublished theme changes" when `themeHasDraft`. The preview reloads from `GET /api/tv/preview?class=` after each save.
  - Every control has a visible label; Up/Down buttons are the keyboard alternative to drag.

- [ ] **Step 1: Implement the components.**
- [ ] **Step 2: Type-check** — `cd cms && npx tsc --noEmit` → no errors. `npx next build` → succeeds.
- [ ] **Step 3: Commit** — `git commit -m "Add the TV home builder to the console"`

---

### Task 9: Console — assignments

**Files:**
- Create: `cms/app/components/tv/AssignmentsPanel.tsx`
- Modify: `cms/app/components/ManagementApp.tsx` (render it for `tv-assign`)

**Interfaces:**
- Consumes: `GET /api/tv/assignments`, `PUT /api/tv/assignments/rooms`, `PUT /api/tv/assignments/tvs/:deviceId`, `GET /api/tv/classes`; TVs via `dm<Device[]>(token, "/devices")` from `cms/app/hooks/useDeviceManager.ts`.
- Produces: `AssignmentsPanel({ token, canViewDevices })`.
  - Rooms table: room, class (or "Default (<name>)"), filter box, tick boxes, "Select range" (from/to) and "Select floor" (prefix) which send the `select` form; "Set class…" with a class picker including "Default". Unpublished classes are marked "Not published — these rooms show the default".
  - TVs section (only when the user has `devices.view`; otherwise the line `TV list needs device access. Per-TV classes already set are listed below.`): each TV's name, room, class picker ("Use room's class" = null) and a "Copy TV link" button copying `${tvAppOrigin}/?view=tv&room=<room>&tv=<id>`.
  - Overrides whose device isn't in the list show `TV no longer registered` with Remove.

- [ ] **Step 1: Implement.**
- [ ] **Step 2: `cd cms && npx tsc --noEmit` and `npx next build` succeed.**
- [ ] **Step 3: Commit** — `git commit -m "Add TV class assignments to the console"`

---

### Task 10: End-to-end check in the dev stack

**Files:** none new (fixes go in the task they belong to, as a new commit).

- [ ] **Step 1:** Apply the migration to the dev DB (`docker compose exec backend npx prisma migrate deploy`), rebuild backend and cms (`docker compose up -d --build --no-deps backend cms`, keeping `PMS_SERVICE_URL`, `PORTAL_SERVICE_URL`, `DEVICE_MANAGER_URL` set to the host ports 4320/4310/4300), run tv-landing dev server.
- [ ] **Step 2:** In the browser: TV `?view=tv&room=101` shows Cast, Menus, Connect, Concierge (seeded); Connect opens Wi-Fi info, Concierge the services list.
- [ ] **Step 3:** Console: duplicate "Guest room" → "Conference"; new theme "Corporate blue" from Classic; change tiles; preview updates; publish; assign range 200–299 → room 201's TV shows Conference; room 101 unchanged.
- [ ] **Step 4:** Per-TV: set an override for a registered TV id; `?view=tv&room=101&tv=<id>` shows its class.
- [ ] **Step 5:** Stop the backend while the TV is showing → screen stays; restart → refreshes.
- [ ] **Step 6:** Whole suites: backend, tv-landing; cms build. Record the counts in the ledger.
