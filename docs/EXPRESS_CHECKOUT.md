# Express checkout pilot

## Test setup

The Controller accepts **test keys only**. Set STRIPE_TEST_SECRET on the backend using the hotel’s secret store. Set STRIPE_SUCCESS_URL to the hotel’s HTTPS confirmation page, then recreate the backend. The URL should say that the hotel is confirming the payment. A browser redirect cannot mark a bill paid. Leave both variables unset on guest systems. Use a separate test hotel and simulated PMS data.

The hosted Stripe page selects eligible methods from that test account. Enable cards and any supported wallets or Zip in the Stripe Dashboard. Check the account, customer location, currency, device and merchant eligibility before promising a method. The pilot accepts AUD, USD, EUR, GBP, CAD and NZD, with a minimum of one major currency unit. Use the hotel’s configured currency. Never use a real card in this pilot.

## Desk and TV

1. Check the current stay and final folio in the test PMS. Use an opaque folio reference, without names or card numbers. The Controller cannot calculate the final balance from individual posted charges.
2. In Guest gateway → Billing → Room charges, select an occupied room with a paired TV. Enter the reference and confirmed balance. Review the confirmation before sending.
3. On that TV, open Guest services → Show payment code. Scan using a phone and review the total on Stripe. The QR hides after 90 seconds. Treat the link as private until it expires. A photograph can still open a valid link.
4. Wait for server verification. On cancellation, wait until Stripe confirms expiration before replacing the link. A network error hides the code on refresh and keeps the stay locked. A change of stay hides the balance and schedules expiration. An offline Controller cannot immediately invalidate a photographed link.
5. When paid, match the payment ID, amount and folio against Stripe. Record it once in the test PMS. Confirm the posting in Aurora and finish checkout in the PMS. Aurora records the staff account. Payment does not release the room or clear a casting session.
6. For a pending payment, wait. For review, verify the original transaction with finance. Never collect a second payment to resolve an uncertain one. Review cases remain locked for manual investigation.

## Limits and checks

This pilot uses outbound status checks. Before accepting live money, add signed event delivery with replay protection, payment and refund reconciliation, a production PMS folio and tender integration, reviewed escalation procedures, and end-to-end testing with each merchant account. Do not enable live keys in the pilot.

Run the backend express-checkout test with EXPRESS_TEST_DATABASE_URL set to a migrated disposable PostgreSQL instance. The provider is simulated. The three requests to Stripe (create, read, expire) were also sent to [stripe-mock](https://github.com/stripe/stripe-mock) on 2026-12-31 and accepted. The test covers authorization, duplicate submissions, interruption, pending and paid states, manual acknowledgement, cancellation, turnover and reset.

## Shared code

Run `node tools/duplicate-bodies.cjs` at repository root with backend dependencies installed. It flags repeated TypeScript bodies of at least 65 printed characters, ignoring comments, tests and symlinked modules. Review the results before sharing code. A common implementation can still need different settings or isolated build contexts. The shared command runner and persistence helpers are linked into each local TypeScript source tree and included in the applicable Docker contexts. Preserve symlinks when exporting a build.

## Per-hotel guest experience

Open Guest gateway → Billing → Room charges → Hotel messages, receipts & TV films as a configuration administrator. The hotel name initially follows this Controller's landing page. Each Controller stores its own saved property identity, contact information, desk address, guest note, TV copy and film selections. This does not select between multiple brands sharing one Controller.

Test mail delivery is off until an administrator enables it. Configure the Controller's SMTP server, sender and TLS first. Use a test-only mailbox and mail sink. The guest email comes from the matching paid Stripe session. The guest and front desk have separate messages. The guest does not get the desk recipient or room number. The ledger stores delivery state, without a copy of the guest's address. ACCEPTED means the SMTP server accepted the message. It does not prove inbox delivery. CHECK or a persistent SENDING state needs manual reconciliation against the mail server before resending. No blind retransmission follows an ambiguous SMTP result.

The payment, manual PMS posting and actual checkout are distinct. A change to a vacant room with a new stay ID records departure in PostgreSQL. The TV clears the previous stay through the normal reset procedure. A paired TV can request a farewell for two minutes after reset starts. During the stay, the TV keeps a translated farewell in memory. After a reload at departure or an interruption, it can fall back to the hotel message. A change to a different occupied stay must not display a previous guest’s bill. When a guest departs before payment verification, review the payment manually.

Turn on language matching to use the PMS guest language (FIAS GL, OHIP guest language, or webhook guest.language). The webhook also accepts guest.bookingLocale such as es-MX and guest.bookingCountry such as JP. Supply the booking market only when provided by the reservation. The country hint is optional, disabled by default and limited to selected markets. The guest’s explicit language takes precedence. Unrecognized languages and uncertain locations use the two hotel messages. Disable matching to always use the hotel messages. No name, nationality, device location or IP lookup is used.

Each film plays muted for up to eight seconds. Use active MP4 uploads in Media library, excluding rentals. Recommended export is 1920 × 1080 H.264, 24–30 fps, yuv420p, with the MP4 index at the start. The TV uses a static background for reduced motion or playback failure. The remote can dismiss the message. The two default films are pre-rendered by tools/stay-film.cpp with procedural material and HDR environment maps and approximate shading effects. To regenerate one, pipe its raw RGB24 output to FFmpeg with 1920x1080 at 24 fps and libx264. Pass sunset to the renderer for departure. The artwork contains no property name or guest data.
