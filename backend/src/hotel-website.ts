import type { PrismaClient } from "@prisma/client";
import { z } from "zod";

/** The hotel's public website, opened on guests' phones. An empty value turns it off. */
export const website = z.string().trim().max(300)
  .transform((v) => (!v || /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : "https://" + v) || null)
  .refine((v) => {
    if (v === null) return true;
    const u = URL.canParse(v) ? new URL(v) : undefined;
    return u?.protocol === "https:" && u.hostname.includes(".") && !u.username && !u.password && !/\s/.test(v);
  }, "Enter the hotel website as an https:// address")
  .nullable();

/** Never blocks pairing or Wi-Fi sign-in: without an answer the guest simply stays on our page. */
export async function hotelWebsite(db: PrismaClient) {
  try {
    return (await db.hotelLandingPage.findFirst({ select: { websiteUrl: true } }))?.websiteUrl ?? null;
  } catch {
    return null;
  }
}
