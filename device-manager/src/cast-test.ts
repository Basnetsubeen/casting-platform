import tls from "node:tls";
import { hasAppSnapshot, isPage, openApp, PAGE, PLAYER, decodeCastMessage, encodeCastMessage, NS, splitFrames, type ReceiverStatus } from "./castv2.js";

const MEDIA = "urn:x-cast:com.google.cast.media", SENDER = "test-0";
const OPEN_MS = 15_000, PLAY_MS = 15_000, WATCH_MS = 6000;
export type TestStep = "reach" | "busy" | "open" | "play" | "steady" | "interrupted";
/** `step` is where it stopped. Null when the clip played through. */
export type TestResult = { at: number; ok: boolean; step: TestStep | null; openMs: number | null; playMs: number | null; stalls: number; message: string };
type Media = { playerState?: string; idleReason?: string; currentTime?: number; media?: { contentId?: string } };
type Body = { type?: string; status?: ReceiverStatus | Media[]; reason?: string };

const SAID: Record<TestStep, string> = {
  reach: "The Chromecast did not answer.", busy: "Something is being cast, so it was not tested.", open: "The player did not open. The Chromecast may have no internet.",
  play: "The player opened but the clip did not start. The Chromecast may not reach the hotel’s server.", steady: "The clip started and then stopped moving.", interrupted: "Somebody began to cast, so the test stopped.",
};

/** Casts a short dark, silent clip the way a phone would, watches it move, and closes it. It never takes over from a guest.
 * With `page`, an SVG, it shows that picture instead and leaves it on screen. The picture travels in the message: a room's code never has a web address. */
export function castTest(ip: string, clip: (server: string) => string, opts: { page?: string; port?: number; watchMs?: number; openMs?: number; now?: () => number } = {}): Promise<TestResult> {
  const now = opts.now ?? Date.now, began = now(), watch = opts.watchMs ?? WATCH_MS, patience = opts.openMs ?? OPEN_MS;
  const picture = opts.page && "data:image/svg+xml;base64," + Buffer.from(opts.page).toString("base64");
  return new Promise((resolve) => {
    let pending: Buffer = Buffer.alloc(0), step: TestStep = "reach", id = 0, session = "", transport = "", asked = began, loaded = 0, first: { at: number; time: number } | null = null, last = "", done = false;
    const out = { openMs: null as number | null, playMs: null as number | null, stalls: 0 };
    // Receivers use their own certificates, as in castv2.ts. Nothing secret is sent.
    const socket = tls.connect({ host: ip, port: opts.port ?? 8009, rejectUnauthorized: false });
    const write = (to: string, namespace: string, body: object) => { if (!socket.destroyed) socket.write(encodeCastMessage({ sourceId: SENDER, destinationId: to, namespace, payload: JSON.stringify(body) })); };
    const finish = (failed: TestStep | null) => {
      if (done) return;
      done = true;
      clearTimeout(limit); clearInterval(ask);
      // Only ever our own player. A guest's app has another session.
      if (session && failed !== "interrupted" && (failed || !picture)) write("receiver-0", NS.receiver, { type: "STOP", sessionId: session, requestId: ++id });
      setTimeout(() => socket.destroy(), 200);
      resolve({ at: began, ok: !failed, step: failed, ...out, message: failed ? SAID[failed] : `Played after ${((out.openMs! + out.playMs!) / 1000).toFixed(1)} seconds${out.stalls ? `, and paused to load ${out.stalls === 1 ? "once" : out.stalls + " times"}` : ""}.` });
    };
    let limit = setTimeout(() => finish(step), 5000);
    const next = (to: TestStep, ms: number) => { step = to; clearTimeout(limit); limit = setTimeout(() => finish(step), ms); };
    const ask = setInterval(() => { if (transport) write(transport, MEDIA, { type: "GET_STATUS", requestId: ++id }); }, 500);

    socket.once("secureConnect", () => { write("receiver-0", NS.connection, { type: "CONNECT" }); write("receiver-0", NS.receiver, { type: "GET_STATUS", requestId: ++id }); });
    const receiver = (s: ReceiverStatus) => {
      if (!hasAppSnapshot(s)) return;
      const app = openApp(s) as (ReturnType<typeof openApp> & { transportId?: string }) | undefined;
      if (step === "reach") {
        if (app && !isPage(app)) return finish("busy");
        asked = now();
        next("open", patience);
        return write("receiver-0", NS.receiver, { type: "LAUNCH", appId: PLAYER, requestId: ++id });
      }
      if (session && app?.sessionId !== session) return finish(app ? "interrupted" : step);
      if (step === "open" && app) {
        if (app.appId !== PLAYER) return finish("interrupted");
        if (!app.sessionId || !app.transportId) return;
        session = app.sessionId; transport = app.transportId; loaded = now(); out.openMs = loaded - asked;
        next("play", PLAY_MS);
        write(transport, NS.connection, { type: "CONNECT" });
        write(transport, MEDIA, { type: "LOAD", requestId: ++id, sessionId: session, autoplay: true, currentTime: 0, media: picture
          ? { contentId: picture, contentType: "image/svg+xml", streamType: "NONE", metadata: { metadataType: 0, title: PAGE } }
          : { contentId: clip(socket.localAddress?.replace(/^::ffff:/, "") ?? ""), contentType: "video/mp4", streamType: "BUFFERED" } });
      }
    };
    const media = (m: Media) => {
      if (picture && step === "play" && m.media?.contentId === picture && (m.playerState === "PAUSED" || m.playerState === "PLAYING")) { out.playMs = now() - loaded; return finish(null); }
      const state = m.playerState ?? "", time = m.currentTime ?? 0;
      if (step === "play" && state === "IDLE" && m.idleReason === "ERROR") return finish("play");
      if (step === "play" && state === "PLAYING") { out.playMs = now() - loaded; first = { at: now(), time }; next("steady", watch * 3); }
      else if (step === "steady" && first) {
        if (state === "BUFFERING" && last === "PLAYING") out.stalls++;
        if (state === "IDLE") return finish("steady");
        // Real progress, not just a player that says it plays.
        if (now() - first.at >= watch && time - first.time >= (watch / 1000) * 0.6) return finish(null);
      }
      last = state;
    };
    socket.on("data", (part) => {
      if (pending.length + part.length > 1_000_000) return void socket.destroy();
      const read = splitFrames(Buffer.concat([pending, part]));
      pending = read.rest;
      for (const frame of read.frames) {
        try {
          const m = decodeCastMessage(frame), body = JSON.parse(m.payload) as Body;
          if (m.namespace === NS.heartbeat && body.type === "PING") write(m.sourceId || "receiver-0", NS.heartbeat, { type: "PONG" });
          else if (m.sourceId === "receiver-0" && m.namespace === NS.receiver && body.type === "RECEIVER_STATUS") receiver((body.status ?? {}) as ReceiverStatus);
          else if (m.namespace === NS.receiver && body.type === "LAUNCH_ERROR") finish("open");
          else if (transport && m.sourceId === transport && m.namespace === MEDIA && body.type === "LOAD_FAILED") finish("play");
          else if (transport && m.sourceId === transport && m.namespace === MEDIA && body.type === "MEDIA_STATUS" && Array.isArray(body.status) && body.status[0]) media(body.status[0]);
        } catch { /* one unreadable message must not end the test */ }
      }
    });
    socket.on("error", () => finish(step));
    socket.once("close", () => finish(step));
  });
}
