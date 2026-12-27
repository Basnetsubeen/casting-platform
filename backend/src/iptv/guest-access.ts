import type { PrismaClient } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { fromGuestWifi } from "../guest-network.js";
import type { WifiSession } from "../wifi.js";
import { getIptvSettings } from "./settings.js";

/** The device's live Wi-Fi session, only if it is still on the IP the session was started from. */
export async function activeGuestSession(app: FastifyInstance, ip: string): Promise<(WifiSession & { roomNumber?: string | null }) | null> {
  let mac: string | null = null;
  try {
    mac = await app.portal.lookup(ip);
  } catch {
    /* treat as offline */
  }
  const session = mac ? await app.wifi.activeByMac(mac) : null;
  // A device back on a new IP isn't in the allow set under that IP: show sign-in again.
  if (!session || session.expiresAt <= new Date() || session.ip !== ip) return null;
  // Revocation is immediate even if the gateway has not yet received the
  // next allowlist, or an old session is still waiting for reconciliation.
  if (session.codeId) {
    const code = await app.wifi.getCode(session.codeId);
    if (!code || code.revokedAt) return null;
    if (code.roomNumber && code.stayId) {
      const room = await app.wifi.roomGuest(code.roomNumber);
      if (!room?.isActive || room.stayId !== code.stayId) return null;
    }
    return { ...session, roomNumber: code.roomNumber };
  }
  return session;
}

/** Who may watch: anything off guest Wi-Fi (TVs), and on guest Wi-Fi only phones signed in with a code. */
export async function guestAccess(app: FastifyInstance, db: PrismaClient, ip: string): Promise<{ ok: true; phone: boolean; wifiSessionId?: string; roomNumber?: string | null; codeId?: string | null } | { ok: false; message: string }> {
  if (!fromGuestWifi(ip)) return { ok: true, phone: false };
  // Switched off uses the sign-in text too: the portal hides Live TV then anyway.
  const session = (await getIptvSettings(db)).phoneLiveTv ? await activeGuestSession(app, ip) : null;
  if (!session) return { ok: false, message: "Sign in to the hotel Wi-Fi to watch TV." };
  if (session.method !== "CODE") return { ok: false, message: "Live TV is for hotel guests. Ask the front desk for a Wi-Fi code." };
  return { ok: true, phone: true, roomNumber: session.roomNumber, wifiSessionId: session.id, codeId: session.codeId };
}
