# Guest services on the room TV — design

Project 4. The user asked for guest services on the TV (requests, messages, wake-up, surveys), using the Nonius TV checklist as the benchmark: match its scope, but be more secure, more reliable and easier to use. The user handed the decisions to Claude ("keep going with the best for now"); every choice below is Claude's call and can be corrected.

## Intent

A guest in the room uses the TV remote to ask the hotel for things, set a wake-up call, answer a short survey, and read messages the hotel sends to their room. Staff handle all of it from the console. Today the TV only shows information (home, menus, services directory, live TV); the room iPads already send six fixed requests and set an alarm that rings only on the iPad.

## Goals

- **Requests from the TV:** the guest picks from a list the hotel edits, confirms, and sees each request as "Sent" then "Done". They can cancel one that is still open. Staff see and close them where they already do (Hotel → Room iPads, "Open requests"). The iPad uses the same list.
- **Messages to a room:** staff write a short message to one room or to every occupied room. The TV shows it over whatever is on screen until the guest presses OK. Staff see when it was read.
- **Wake-up calls:** the guest sets or clears a wake-up time from the TV; the iPad and the front desk can set the same one. At the time, a TV that is on shows a full-screen alarm with a sound until OK or Snooze (10 min). If no one answers within 5 minutes, the console flags "Not answered — call the room". The front desk sees every upcoming and missed wake-up call in one list.
- **Survey:** staff write one stay survey (up to 5 questions, each rated 1–5). Guests answer it with the remote, once per stay. Staff see anonymous results: response count and average per question.
- **TV pairing:** a room TV proves which room it is in before it can do any of the above (see Security).

## Non-goals

- Real ordering (menu items, quantities, prices, posting charges to the PMS folio). Requests can be "Breakfast tray" or "Room service call-back"; a priced order flow is a later project.
- Two-way chat or guests typing free text with the remote. Messages are one way, from the hotel.
- Turning the TV on for a wake-up call. That depends on LG power-on commands nobody has verified; the console alert covers a TV that is off.
- Phones and guest Wi-Fi. Everything here is the room TV (and the existing iPad).
- Languages other than English.

## Anti-goals

- A request, message or wake-up that silently goes nowhere. Every one has a visible state for the guest and for staff.
- Anything on the network acting "as room 101" without being the paired TV or iPad of room 101. The `?room=` query the TV home uses today stays read-only.
- Survey answers tied to a guest's name or room in what staff see.
- A missed wake-up call that nobody hears about.

## Approaches

1. **Per-TV pairing token (chosen).** Staff press "Pair a TV" for a room in the console and get a one-time 6-digit code (10 minutes, single use). The installer types it on the TV with the remote. The TV gets a long random token, kept in the browser's local storage; the backend stores only its hash. Every guest-service call carries the token. This is the iPad's enrollment pattern, already built and reviewed (`backend/src/tablets.ts`), so it is reused, not reinvented.
2. **Trust the TV network plus `?room=`.** No setup, but anything on the TV network could send requests or clear another room's wake-up. Rejected: fails the security goal.
3. **Guest's phone via a QR code on the TV.** Easy typing, but the user asked for services on the TV and the remote. Kept as a possible later addition.

## Decided design

### Pairing (Security)
- New model `RoomTv` (id, roomId, tokenHash unique, label such as "Bedroom", pairedAt, lastSeen). A room can have several TVs (suites). Codes reuse the iPad's code generation, hashing and `AttemptLimiter` rate limit.
- Console: Hotel → **Room iPads** becomes **Room devices**, with the TVs listed per room next to the iPad: "Pair a TV", the code to type, last seen, and "Remove".
- TV: an unpaired TV still shows the home and live TV exactly as today. Guest-service screens say "This TV isn't set up for guest services yet. The front desk can set it up." The installer enters the code through a "Set up this TV" entry that guests don't stumble into.
- Pairing and every guest-service call refuse guest Wi-Fi addresses (`fromGuestWifi`), like Project 2's TV routes.

### Room state on the TV
- One call, `GET /api/tv/room` with the token, returns everything the TV needs: open and recent requests, unread messages, the wake-up call, the request options, and the survey if this stay hasn't answered it. The TV polls it every 20 seconds, and immediately after any action. The alarm fires from the TV's own clock using the returned time, so it rings on time between polls.
- `POST /api/tv/room/actions` takes one command at a time (request, cancel, message read, wake-up set/clear/snooze/answer, survey answer), with the same per-room rate limit pattern as the iPad's actions.

### Requests
- New model `RequestOption` (title, sortOrder, isActive), edited in the console under Content and media → **Guest requests**, seeded with the six iPad titles. The iPad's fixed `z.enum` becomes a check against active options.
- `RoomRequest` gains `source` ("tv" or "ipad") and `cancelledAt`. A room can have at most 10 open requests and send one every 10 seconds.
- TV screen: the options as large cards; choosing one asks "Send 'Fresh towels' to the front desk?" OK / Back. "My requests" shows each with its time and state (Sent, Done, Cancelled).

### Messages
- New model `RoomMessage` (roomId, title ≤ 60, body ≤ 500, sentBy user, sentAt, readAt). Plain text only.
- Console: in Hotel → Guests and rooms, "Message room" on a room row and "Message all occupied rooms" above the list (`guests.manage`). Each send is audited. The room row shows the last message and whether it was read.
- Messages are deleted when the stay ends (`endRoomStay`).

### Wake-up calls
- New model `WakeUpCall` (roomId unique, at, setBy "tv" | "ipad" | "staff", snoozedUntil, answeredAt, handledAt). The iPad's `RoomTablet.wakeAt` moves into it; the iPad reads and writes the new model with unchanged behaviour.
- Allowed times: within the next 26 hours, as the iPad allows today.
- Console: Hotel → **Wake-up calls** lists upcoming calls (room, time, set by) and missed ones; staff can set or clear a call for a room. A call not answered 5 minutes after it rang (after any snooze) shows as "Not answered — call the room", highlighted, until staff mark it handled.
- The wake-up call is cleared when the stay ends.

### Survey
- New models `Survey` (title, questions JSON: up to 5 rating questions, isActive; one active at a time) and `SurveyResponse` (surveyId, stayKey hash, answers, createdAt). `stayKey` is a hash of the room and the current stay so one answer per stay can be enforced without storing who answered.
- Console: Content and media → **Guest survey**: write the questions, turn it on, see results (responses, average per question, last 30 days). No room numbers or names in results.
- TV: a "Tell us about your stay" entry while a survey is on and this stay hasn't answered. Each question is a row of 1–5 stars chosen with left/right and OK.

### TV app
- A **Guest services** tile type on the TV home (requests, wake-up, survey; messages pop up by themselves), added to the tile list the TV classes already use, so hotels place it like any other tile.
- Everything works with the remote's arrows, OK and Back.

## Constraints

- Follow the existing stack: Fastify + Prisma backend, Next.js console, React TV app, vitest. One Prisma migration.
- English only on guest screens. Console permissions: `guests.manage` for requests, messages and wake-up calls; `content.manage` for request options and the survey; `tablets.manage` for pairing.
- Rate limits and audit like the existing iPad and console routes.

## Left to the builder

- Exact screen layouts, within the existing TV home and console styles.
- The installer's way into "Set up this TV" on the TV.
- The stay boundary used for `stayKey` (reuse what `endRoomStay` ends).
- Whether "Room devices" is a rename of the existing panel or a section inside it.
