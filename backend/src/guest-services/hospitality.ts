import type { ExpressBill, PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { fromGuestWifi } from "../guest-network.js";
import { roomTvFor } from "./token.js";
import { greetingFor } from "./greetings.js";
import { occupied } from "./occupied.js";
import { requirePermission } from "../auth.js";
import { escape, loadEmail, smtp, type Message, type Send } from "../alerts/email.js";
import { verifySession, type CheckoutProvider } from "./stripe.js";

const id = "express-hospitality";
const label = (max: number) => z.string().trim().max(max).regex(/^[^\p{Cc}]*$/u);
const schema = z.object({
  hotel: label(80), address: label(180), contact: label(100),
  thanks: label(280), welcome: label(90), farewell: label(90),
  desk: z.string().trim().email().max(254).or(z.literal("")),
  localize: z.boolean().default(true), useMarket: z.boolean().default(false),
  delivery: z.boolean(), films: z.boolean(),
  arrival: label(80), departure: label(80),
}).strict();
type Hotel = z.infer<typeof schema>;
const initial: Hotel = {
  hotel: "", address: "", contact: "", desk: "", localize: true, useMarket: false, delivery: false, films: true,
  thanks: "Thank you for choosing us. We hope to welcome you back soon.",
  welcome: "Welcome", farewell: "Thank you. Safe travels",
  arrival: "", departure: "",
};

async function settings(db: PrismaClient) {
  const saved = await db.siteConfig.findUnique({ where: { id } });
  const hotel = schema.parse({ ...initial, ...(saved?.payload as Partial<Hotel>) });
  if (!hotel.hotel) hotel.hotel = (await db.hotelLandingPage.findFirst({ select: { hotelName: true } }))?.hotelName || "Your hotel";
  return hotel;
}
const video = (mediaId: string) => ({ id: mediaId, uploaded: true, isActive: true, type: "VIDEO", mime: "video/mp4", film: null } as const);

export function registerHospitality(app: FastifyInstance, db: PrismaClient) {
  const admin = { preHandler: requirePermission("config.manage") };
  const path = "/api/wifi/express/hotel";
  app.get(path, admin, async () => settings(db));
  app.put(path, admin, async (req, reply) => {
    const result = schema.safeParse(req.body);
    if (!result.success) return reply.badRequest("Check the hotel information and desk email.");
    const payload = result.data;
    if (!payload.welcome || !payload.farewell || !payload.thanks || !payload.hotel)
      return reply.badRequest("Enter the hotel name and all three messages.");
    if (payload.delivery) {
      const mail = await loadEmail(db);
      if (!payload.desk || !mail.host || !mail.from || mail.security === "none")
        return reply.badRequest("Configure secure outgoing email and the front desk address first.");
    }
    for (const clip of [payload.arrival, payload.departure]) {
      if (clip && !await db.mediaGallery.findFirst({ where: video(clip), select: { id: true } }))
        return reply.badRequest("Choose an active MP4 upload that is not a rental film.");
    }
    await db.siteConfig.upsert({ where: { id }, create: { id, payload }, update: { payload } });
    return payload;
  });

  // Fetched only when a paired TV sees a transition. Never expose desk details on the TV.
  app.get("/api/tv/greeting", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (fromGuestWifi(req.ip)) return reply.forbidden();
    const screen = await roomTvFor(db, req);
    if (!screen || !screen.room.isActive || screen.room.meeting) return reply.unauthorized();
    const departure = !occupied(screen.room);
    if (departure && (screen.room.guestDisplayName || screen.room.reservationId ||
      !screen.tv.resetRequestedAt || Date.now() - screen.tv.resetRequestedAt.getTime() > 120_000)) return reply.code(204).send();
    if (!departure && screen.tv.resetId) return reply.code(204).send();
    const h = await settings(db);
    const clip = departure ? h.departure : h.arrival;
    const selected = clip && h.films && await db.mediaGallery.findFirst({ where: video(clip), select: { id: true } });
    const pair = !departure && h.localize ? greetingFor(screen.room.guestLanguage, h.useMarket) : undefined;
    return { departure, hotel: h.hotel, message: departure ? h.farewell : pair?.[0] ?? h.welcome,
      ...(pair && { goodbye: pair[1] }),
      ...(departure && h.localize && { useGoodbye: true }),
      video: !h.films ? null : selected ? "/media/files/" + encodeURIComponent(selected.id) : departure ? "/farewell.mp4" : "/welcome.mp4" };
  });
}

export function receipt(b: ExpressBill, h: Hotel, guest: boolean): Message {
  const total = new Intl.NumberFormat("en", { style: "currency", currency: b.currency, currencyDisplay: "code" }).format(b.amountCents / 100);
  const subject = "[TEST] " + h.hotel + (guest ? " · Your payment receipt" : " · Payment received for room " + b.roomNumber);
  const title = guest ? "Here’s your receipt" : "Payment received";
  const note = guest ? h.thanks : "Verify the payment and folio in the property system before completing checkout.";
  const lines = [guest ? "Test payment received" : "Room " + b.roomNumber + " · Folio " + b.folio,
    b.paidAt!.toUTCString(), "Reference " + b.paymentId, "Test only · No money was collected."];
  const details = [h.address, h.contact].filter(Boolean).join(" · ");
  const text = [h.hotel, title, total, ...lines, note, details].join("\n");
  const html = '<div style="font:16px/1.55 Arial;color:#13313a;max-width:560px;margin:auto;border:1px solid #ccdeda;border-radius:20px;overflow:hidden">' +
    '<div style="padding:32px;background:#10323c;color:#fff"><strong style="color:#ade8d8">' + escape(h.hotel) +
    '</strong><h1 style="font:34px Georgia;margin-bottom:0">' + title + '</h1></div><div style="padding:32px"><b style="font-size:29px;color:#07665d">' +
    escape(total) + '</b><p>' + lines.map(escape).join("<br>") +
    '</p><p style="padding:20px;background:#f6f2e8;border-radius:12px">' + escape(note) +
    '</p><p>🙏 ' + escape(h.hotel) + '<br>' + escape(details) + '</p></div></div>';
  return { subject, html, text };
}

// No guest email addresses in the ledger. Ask Stripe for the verified session again when needed.
export async function deliver(db: PrismaClient, b: ExpressBill, stripe: CheckoutProvider, send: Send = smtp) {
  const h = await settings(db);
  const mail = await loadEmail(db);
  for (const field of ["deskMail", "guestMail"] as const) {
    if (b[field] !== "QUEUED") continue;
    const guest = field === "guestMail";
    let recipient = h.desk;
    if (guest && h.delivery) {
      const s = verifySession(b, await stripe(b, false));
      if (s.payment_status !== "paid" || s.status !== "complete" || s.payment_intent !== b.paymentId) throw Error("Payment changed");
      const parsed = z.string().email().max(254).safeParse(s.customer_details?.email);
      recipient = parsed.success ? parsed.data : "";
    }
    const canSend = h.delivery && mail.host && mail.from && mail.security !== "none" && recipient;
    // Claim separately. SMTP may have accepted a message even when its final reply was lost.
    const claimed = await db.expressBill.updateMany({ where: { id: b.id, [field]: "QUEUED" },
      data: { [field]: canSend ? "SENDING" : h.delivery ? "CHECK" : "OFF" } });
    if (!claimed.count || !canSend) continue;
    let status = "CHECK";
    try {
      const refused = await send({ ...mail, recipients: [recipient] }, receipt(b, h, guest));
      if (!refused.length) status = "ACCEPTED";
    } catch { /* Never log SMTP errors containing customer details. */ }
    await db.expressBill.updateMany({ where: { id: b.id, [field]: "SENDING" }, data: { [field]: status } });
  }
}
