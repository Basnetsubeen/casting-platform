# Design

The CSS files are the source of truth. Update this page when the tokens change.

## Principles

- Staff consoles look like network equipment software: a navy frame, white panels and dense tables. One blue marks the primary action.
- Guest screens stay calm, warm and hotel-like: paper tones, brass and serif headlines.
- Plain words. Say what happened and what to do next.
- TV screens must read from across the room and work with a remote.

## Colours

The hotel console and the hub share one palette, set in `cms/app/console.css` and `cms/app/fleet/fleet.css`: frame `#142340`, menu `#1a2b4c`, page `#f5f5f8`, panel `#fff`, text `#232333`, secondary text `#666678`, line `#e3e3ec`, accent `#2451bd`.

Guest screens use the tokens below, defined in `cms/app/globals.css` and mirrored as `--ec-*` in `tv-landing/src/app.css`.

| Token | Value | Use |
|---|---|---|
| `--canvas` | `#f6f3ed` | Page background |
| `--surface` | `#fffdf9` | Cards |
| `--ink` | `#23262b` | Text |
| `--ink-soft` | `#3d4148` | Labels |
| `--muted` | `#6e6a62` | Secondary text |
| `--line` | `#e4ddd0` | Borders |
| `--accent` | `#8a6a2f` | Primary actions, focus ring |
| `--accent-strong` | `#6f5524` | Primary hover |
| `--accent-soft` | `#f3ead8` | Accent tint |
| `--danger` / `--danger-soft` | `#a3332b` / `#f7e3e0` | Errors |
| `--success` / `--success-soft` | `#3f6b4a` / `#e3ede4` | Healthy |

TV dark theme: `--ec-night` `#1c1e22`, `--ec-night-raised` `#26292e`, `--ec-on-night` `#f4efe6`, `--ec-brass-light` `#c8a86b`. Hotels can override TV colours with themes.

## Type

| Surface | Body | Headlines |
|---|---|---|
| Consoles | Inter | Inter |
| Room iPad | Inter | Iowan Old Style / Palatino |
| TV and guest pages | DM Sans | Newsreader |

TV text uses `rem`. The base size rises to 20px at 1600px wide, 28px at 2560px and 40px at 3200px.

## Components

- Consoles: every page comes from the list in `cms/app/lib/products.ts`. It gives the menu, title, note, search words and permission. See [the page map](CONSOLE.md).
- Consoles: a 52px top bar, a 76px product rail and a 204px page panel, set as `--top`, `--rail` and `--pages` in `shell.css`. The hub's rail is 86px.
- Consoles: first pages say what is wrong and why, then show the whole hotel or fleet at a glance. Styles are in `live.css`. Status always has a shape as well as a colour (`Mark`).
- Consoles: details open in a side panel over the page, and the address keeps it. Readings are one strip (`.kpis`, `.fl-metrics`), not a row of cards.
- Consoles: text is never below 12px.
- Consoles: build pages from `Panel`, `Table`, `Text` and the drawer in `cms/app/components/gateway/kit.tsx`. A list goes in a table, and its editor opens in a drawer.
- Console: reuse `.btn`, `.btn-primary`, `.field` and `.input`. Icons come from `lucide-react`.
- Radius is 10px for cards and 8px for controls. Shadow is `--shadow`.
- Styling is plain CSS and CSS modules. There is no Tailwind.
- 3D: `cms/app/components/scene`. `stage.ts` has the camera, sky, sun, soft shadows, wet reflection, shaded corners, light in the air, motion blur for the camera and for each moving thing, and the ACES curve with a colour grade. `motion.ts` has the jointed arm and the sparks. `hotel.ts`, `device.ts`, `flow.ts`, `city.ts`, `net.ts` and `globe.ts` are the scenes, `View.tsx` puts them on a page, and `RoomWall` gives any page with rooms the hotel. Signs keep their size on screen, so text stays readable. Surfaces and the sky are worked out in `textures.ts`, so there are no picture files. A scene shows only readings, never decoration that looks like one, and the page always keeps a plain view.

## Accessibility

- Keep the visible `:focus-visible` outline.
- Never signal status by colour alone.
- Keep text contrast at 4.5:1 or better.
