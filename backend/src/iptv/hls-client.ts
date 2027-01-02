import { Readable } from "node:stream";
import { Agent, fetch } from "undici";
import type { IptvSettings } from "./settings.js";
import { subtitlesOf, type Line } from "./sound.js";

const TIMEOUT_MS = 2000;
/** What iptv-hls has to keep of a stream besides the picture and the first sound. */
export const pids = (lines: Line[]) => {
  const sounds = lines.flatMap((l) => ("described" in l ? [l.pid] : [])), subtitles = subtitlesOf(lines).map(({ id, pid, kind, page, extra }) => ({ id, pid, kind, page, extra }));
  return { ...(sounds.length > 1 && { sounds }), ...(subtitles.length && { subtitles }) };
};
type Station = { id: string; kind: "TV" | "RADIO"; interfaceName: string | null; sources: { url: string; audioIsAac: boolean; sounds?: number[]; subtitles?: unknown[]; video: "copy" | "convert" }[] };
export type Recordings = { hours: number; bytes: number; maxBytes: number; free: number; channels: { id: string; from: number; to: number; bytes: number }[]; results: { id: string; result: string }[] };
export type StartResult = "started" | "running" | "busy" | "no-interface" | "down" | "rejected";

const heard = (sound?: string) => (sound ? "?sound=" + encodeURIComponent(sound) : "");
/** Talks to the host iptv-hls service. Control calls time out after 2 s; file streams never do. */
export class HlsClient {
  private agent: Agent | null = null;
  private readonly base: string;

  constructor(private readonly opts: { socketPath: string; url?: string; headersTimeoutMs?: number;
    /** Where each stream may come from, when the hotel checks that. */
    senders?: () => Promise<(source: string) => string[]> }) {
    this.base = opts.url?.replace(/\/$/, "") || "http://localhost";
  }

  private req(path: string, init: { method?: string; body?: unknown; timeout?: boolean; signal?: AbortSignal } = {}) {
    if (!this.opts.url) this.agent ??= new Agent({ connect: { socketPath: this.opts.socketPath } });
    return fetch(`${this.base}${path}`, {
      method: init.method ?? "GET",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      dispatcher: this.opts.url ? undefined : this.agent!,
      signal: init.signal ?? (init.timeout === false ? undefined : AbortSignal.timeout(TIMEOUT_MS)),
    });
  }

  private async from() {
    // Playing without the check beats not playing. The guard itself reports a strange sender.
    const of = await this.opts.senders?.().catch(() => undefined);
    return (url: string) => { const from = of?.(url) ?? []; return from.length ? { from } : {}; };
  }

  async start(channel: { id: string; kind: "TV" | "RADIO" }, order: string[], aac: (src: string) => boolean, settings: IptvSettings, convert: (src: string) => boolean, tracks: (src: string) => Line[] = () => []): Promise<StartResult> {
    try {
      const from = await this.from();
      const res = await this.req(`/channels/${encodeURIComponent(channel.id)}`, {
        method: "PUT",
        body: { kind: channel.kind, sources: order.map((url) => ({ url, ...from(url), audioIsAac: aac(url), ...pids(tracks(url)), video: convert(url) ? "convert" : "copy" })), interfaceName: settings.interfaceName, maxChannels: settings.maxChannels, maxConversions: settings.maxConversions, rewindMinutes: settings.rewindMinutes },
      });
      if (res.status < 200 || res.status > 299) {
        await res.body?.cancel();
        return [502, 503, 504].includes(res.status) ? "down" : "rejected";
      }
      const { result } = (await res.json()) as { result?: string };
      return result === "started" || result === "running" || result === "busy" || result === "no-interface" ? result : "rejected";
    } catch (error) { return error instanceof SyntaxError ? "rejected" : "down"; }
  }

  /** Which channels to keep on disk. Null from a service that can't, or doesn't answer. */
  async record(body: { hours: number; maxGb: number; maxChannels: number; channels: Station[] }): Promise<Recordings | null> {
    try {
      const from = await this.from();
      const res = await this.req("/recording", { method: "PUT", body: { ...body, channels: body.channels.map((c) => ({ ...c, sources: c.sources.map((s) => ({ ...s, ...from(s.url) })) })) } });
      if (!res.ok) { await res.body?.cancel(); return null; }
      return (await res.json()) as Recordings;
    } catch { return null; }
  }

  /** One recorded programme, or a piece of it. */
  fetchPast(id: string, what: { from: number; to: number } | string, sound?: string) {
    return this.fetch(id, typeof what === "string" ? "past/" + encodeURIComponent(what) + heard(sound) : `past?from=${what.from}&to=${what.to}`);
  }
  /** Streams the answer through; the caller pipes `body`. Throws if the service is unreachable. */
  async fetchFile(id: string, file: string, sound?: string) {
    if (file === "." || file === "..") throw new Error("bad path segment");
    return this.fetch(id, encodeURIComponent(file) + heard(sound));
  }
  private async fetch(id: string, rest: string) {
    if ([id].some((p) => p === "." || p === "..")) throw new Error("bad path segment"); // encodeURIComponent leaves dots alone
    // Only the wait for headers is limited; the body streams for as long as the viewer stays.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.opts.headersTimeoutMs ?? 10_000);
    let res;
    try { res = await this.req(`/channels/${encodeURIComponent(id)}/${rest}`, { timeout: false, signal: abort.signal }); } finally { clearTimeout(timer); }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    return { status: res.status, headers, body: res.body ? Readable.fromWeb(res.body as never) : null };
  }

  /** A photo or film made small enough for the page on a Chromecast. A film takes a while, so this waits longer than the rest. */
  async picture(file: Readable, kind: "IMAGE" | "VIDEO" | "LOGO", width: number): Promise<Buffer | "busy" | "big" | "unreadable" | "down"> {
    try {
      if (!this.opts.url) this.agent ??= new Agent({ connect: { socketPath: this.opts.socketPath } });
      const res = await fetch(`${this.base}/pictures?kind=${kind}&width=${width}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file, duplex: "half",
        dispatcher: this.opts.url ? undefined : this.agent!, signal: AbortSignal.timeout(200_000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      await res.body?.cancel();
      return res.status === 429 ? "busy" : res.status === 413 ? "big" : res.status === 422 ? "unreadable" : "down";
    } catch { return "down"; }
  }

  async prefer(id: string, from: string, to: string): Promise<boolean> {
    try {
      const res = await this.req("/channels/" + encodeURIComponent(id) + "/prefer", { method: "POST", body: { from, to } });
      if (!res.ok) { await res.body?.cancel(); return false; }
      return (await res.json() as { accepted?: boolean }).accepted === true;
    } catch { return false; }
  }

  async stop(id: string) {
    try { await (await this.req(`/channels/${encodeURIComponent(id)}`, { method: "DELETE" })).body?.cancel(); } catch { /* best effort */ }
  }

  async status(): Promise<{ running: number; max: number; channels?: unknown[]; encoder?: "hardware" | "software"; encoderReason?: string; converting?: number; maxConversions?: number; autoMaxConversions?: number } | null> {
    try {
      const res = await this.req("/status");
      if (!res.ok) { await res.body?.cancel(); return null; }
      return (await res.json()) as NonNullable<Awaited<ReturnType<HlsClient["status"]>>>;
    } catch { return null; }
  }
}
