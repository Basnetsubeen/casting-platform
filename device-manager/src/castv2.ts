import tls from "node:tls";

/**
 * Minimal Google Cast v2 sender. A Cast message is a protobuf `CastMessage` framed with a 4-byte
 * big-endian length, sent over TLS to port 8009. Only string payloads (JSON) are used, so the
 * protobuf side is six fields, encoded by hand instead of pulling in a protobuf runtime.
 */

export const NS = {
  connection: "urn:x-cast:com.google.cast.tp.connection",
  heartbeat: "urn:x-cast:com.google.cast.tp.heartbeat",
  receiver: "urn:x-cast:com.google.cast.receiver",
} as const;

export interface CastMessage {
  sourceId: string;
  destinationId: string;
  namespace: string;
  payload: string;
}

function varint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function stringField(field: number, value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([Buffer.from([(field << 3) | 2, ...varint(bytes.length)]), bytes]);
}

export function encodeCastMessage(msg: CastMessage): Buffer {
  const body = Buffer.concat([
    Buffer.from([(1 << 3) | 0, 0]), // protocol_version = CASTV2_1_0
    stringField(2, msg.sourceId),
    stringField(3, msg.destinationId),
    stringField(4, msg.namespace),
    Buffer.from([(5 << 3) | 0, 0]), // payload_type = STRING
    stringField(6, msg.payload),
  ]);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

function readVarint(buf: Buffer, offset: number): [number, number] {
  let result = 0;
  let shift = 0;
  let pos = offset;
  for (;;) {
    if (pos >= buf.length) throw new Error("truncated varint");
    const byte = buf[pos++];
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return [result, pos];
}

/** Decodes one CastMessage body (without the length prefix). Unknown fields are skipped. */
export function decodeCastMessage(body: Buffer): CastMessage {
  const msg: CastMessage = { sourceId: "", destinationId: "", namespace: "", payload: "" };
  let pos = 0;
  while (pos < body.length) {
    const [key, afterKey] = readVarint(body, pos);
    const field = Math.floor(key / 8);
    const wire = key & 7;
    pos = afterKey;
    if (wire === 0) {
      [, pos] = readVarint(body, pos);
    } else if (wire === 2) {
      const [len, afterLen] = readVarint(body, pos);
      const value = body.subarray(afterLen, afterLen + len).toString("utf8");
      pos = afterLen + len;
      if (field === 2) msg.sourceId = value;
      else if (field === 3) msg.destinationId = value;
      else if (field === 4) msg.namespace = value;
      else if (field === 6) msg.payload = value;
    } else {
      throw new Error(`unsupported wire type ${wire}`);
    }
  }
  return msg;
}

/** Splits a TCP stream into message bodies. Returns the bodies and the unconsumed remainder. */
export function splitFrames(buffer: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let pos = 0;
  while (buffer.length - pos >= 4) {
    const len = buffer.readUInt32BE(pos);
    if (buffer.length - pos - 4 < len) break;
    frames.push(buffer.subarray(pos + 4, pos + 4 + len));
    pos += 4 + len;
  }
  return { frames, rest: buffer.subarray(pos) };
}

export interface ReceiverApp {
  appId: string;
  displayName?: string;
  statusText?: string;
  sessionId?: string;
  isIdleScreen?: boolean;
}

export interface ReceiverStatus {
  applications?: ReceiverApp[];
  volume?: { level?: number; muted?: boolean };
  isStandBy?: boolean;
}

const SENDER = "sender-0";
const RECEIVER = "receiver-0";

/**
 * Opens a session to the receiver, sends one receiver-namespace request and resolves with the
 * first RECEIVER_STATUS (or matching error) reply. The connection is always closed afterwards.
 */
export function receiverRequest(
  ip: string,
  request: Record<string, unknown>,
  timeoutMs = 4000,
  port = 8009,
): Promise<ReceiverStatus> {
  return new Promise((resolve, reject) => {
    const requestId = Math.floor(Math.random() * 1e9);
    let pending: Buffer = Buffer.alloc(0);
    let settled = false;
    // Cast receivers use self-signed device certificates; authenticity isn't checked here
    // because this only reads status and issues the same commands any sender on the LAN can.
    const socket = tls.connect({ host: ip, port, rejectUnauthorized: false });
    const finish = (error: Error | null, status?: ReceiverStatus) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(status ?? {});
    };
    const timer = setTimeout(() => finish(new Error("Cast receiver did not answer in time")), timeoutMs);
    const send = (namespace: string, payload: Record<string, unknown>) =>
      socket.write(
        encodeCastMessage({ sourceId: SENDER, destinationId: RECEIVER, namespace, payload: JSON.stringify(payload) }),
      );

    socket.once("secureConnect", () => {
      send(NS.connection, { type: "CONNECT" });
      send(NS.receiver, { ...request, requestId });
    });
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      const { frames, rest } = splitFrames(pending);
      pending = rest;
      for (const frame of frames) {
        let msg: CastMessage;
        let payload: { type?: string; requestId?: number; status?: ReceiverStatus; reason?: string };
        try {
          msg = decodeCastMessage(frame);
          payload = JSON.parse(msg.payload);
          if (!payload || typeof payload !== "object") continue;
        } catch {
          continue;
        }
        if (msg.namespace === NS.heartbeat && payload.type === "PING") {
          send(NS.heartbeat, { type: "PONG" });
          continue;
        }
        if (msg.namespace !== NS.receiver || msg.sourceId !== RECEIVER) continue;
        if (payload.type === "RECEIVER_STATUS" && (payload.requestId === requestId || payload.requestId === 0)) {
          finish(null, payload.status ?? {});
        } else if (payload.requestId === requestId && /ERROR|INVALID|FAILED/.test(payload.type ?? "")) {
          finish(new Error(`${payload.type}${payload.reason ? `: ${payload.reason}` : ""}`));
        }
      }
    });
    socket.once("error", (err) => finish(err));
    socket.once("close", () => finish(new Error("Cast connection closed")));
  });
}

/** A volume update is not evidence of an idle receiver. Only a complete,
 * unambiguous snapshot can confirm a checkout or authorise a test clip.
 * A TV leaves `applications` out when nothing runs, but always says whether it is in standby. */
export function hasAppSnapshot(status: ReceiverStatus | undefined): status is ReceiverStatus {
  const apps = status?.applications ?? (typeof status?.isStandBy === "boolean" ? [] : undefined);
  if (!Array.isArray(apps)) return false;
  let foreground = 0;
  return apps.every(app => app && typeof app.appId === "string" && !!app.appId.trim()
    && (app.displayName === undefined || typeof app.displayName === "string")
    && (app.isIdleScreen === true || ((app.isIdleScreen === false || app.isIdleScreen === undefined)
      && ++foreground === 1 && typeof app.sessionId === "string" && !!app.sessionId.trim())));
}

/** Google's stock player, and the title our own page has in it. */
export const PLAYER = "CC1AD845", PAGE = "Hotel welcome page";
/** Receivers repeat the title of what they show, so our page is known again after a restart. A phone that casts through the same player changes it. */
export const isPage = (app: ReceiverApp | undefined) => app?.appId === PLAYER && !!app.statusText?.includes(PAGE);

/** What is open, also when it is our own page. */
export const openApp = (status: ReceiverStatus) => status.applications?.find((app) => !app.isIdleScreen);

/** The app somebody cast, ignoring the idle backdrop and our own page. */
export function activeApp(status: ReceiverStatus): ReceiverApp | undefined {
  const app = openApp(status);
  return isPage(app) ? undefined : app;
}
