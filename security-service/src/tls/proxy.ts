import net from "node:net";
import { pipeline, Transform } from "node:stream";
import tls from "node:tls";
import { MAX_HELLO, readHello } from "./hello.js";
import { issue, type Pair } from "./x509.js";

export interface TlsReport {
  client: string; port: number; address: string; to: number; host: string | null;
  action: "inspected" | "bypassed" | "refused" | "bad_certificate" | "unreachable"; reason: string | null;
  /** Where the engine sees this connection, so its findings can be matched to the site. */
  inner: string | null;
}
const PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Blocked</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.5rem;color:#1b2430"><h1 style="font-size:1.5rem">This page was blocked</h1>
<p>The hotel’s network security stopped it because of a security rule or because it looked harmful.</p><p>If you need it for work, ask your IT team and tell them the address and the time.</p>`;
const BLOCKED = `HTTP/1.1 403 Forbidden\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(PAGE)}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n${PAGE}`;
const WEB = [443, 8443];
const HELLO_WAIT = 5_000, CONNECT_WAIT = 10_000, IDLE = 10 * 60_000, MAX_SITES = 2_000;

/**
 * Opens encrypted connections so the engine can read them. Each one becomes two: the device to here, and here to the
 * site. Between the two, the traffic crosses the loopback interface, where the firewall hands it to the engine like any
 * other. A connection that must stay private crosses the same way, still encrypted, so app rules see its name.
 */
export async function startProxy(opts: {
  /** Must be created with pauseOnConnect and allowHalfOpen. */
  server: net.Server; authority: Pair; badCertificates: "block" | "pass"; roots?: string[];
  /** Why this site is not opened, or null to open it. */
  bypass: (host: string) => string | null;
  /** The address the device wanted, or null when the connection wasn't redirected here. */
  target: (client: net.Socket) => { address: string; port: number } | null;
  dial: (to: { address: string; port: number }, client: string) => net.Socket;
  inner: { host: string; port: number; source: (client: string) => string; ready?: (port: number) => void; tap?: (data: Buffer) => void };
  report: (r: TlsReport) => void;
}): Promise<{ close: () => Promise<void>; /** The engine stopped this connection. Without this both ends would wait for data that never comes. */ stop: (inner: string) => void }> {
  const contexts = new Map<string, { context: tls.SecureContext; until: number }>();
  const sockets = new Set<net.Socket>();
  const track = <T extends net.Socket>(s: T) => { sockets.add(s.setMaxListeners(30)); s.on("close", () => sockets.delete(s)).on("error", () => undefined); return s; };

  function contextFor(host: string) {
    const known = contexts.get(host);
    if (known && known.until > Date.now()) return known.context;
    if (contexts.size >= MAX_SITES) contexts.delete(contexts.keys().next().value!);
    const context = tls.createSecureContext({ ...issue(host, opts.authority, Date.now()), minVersion: "TLSv1.2" });
    contexts.set(host, { context, until: Date.now() + 14 * 86_400_000 });
    return context;
  }

  // ---- The loopback leg. Both ends live in this process and find each other by address and port ----
  const waiting = new Map<string, (far: net.Socket) => void>(), early = new Map<string, net.Socket>();
  const far = net.createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) => {
    track(socket);
    const key = socket.remoteAddress + ":" + socket.remotePort, join = waiting.get(key);
    if (join) return join(socket);
    early.set(key, socket);
    setTimeout(() => { if (early.get(key) === socket) { early.delete(key); socket.destroy(); } }, 1_000).unref();
  });
  await new Promise<void>((resolve, reject) => far.once("error", reject).listen(opts.inner.port, opts.inner.host, resolve));
  const innerPort = (far.address() as net.AddressInfo).port;
  opts.inner.ready?.(innerPort);
  const leg = (client: string) => new Promise<{ near: net.Socket; far: net.Socket; key: string }>((resolve, reject) => {
    const near = track(net.connect({ host: opts.inner.host, port: innerPort, localAddress: opts.inner.source(client), allowHalfOpen: true }));
    const timer = setTimeout(() => near.destroy(Error("the engine did not let it through")), CONNECT_WAIT);
    let key = "";
    near.on("error", reject).on("close", () => { clearTimeout(timer); waiting.delete(key); }).on("connect", () => {
      key = near.localAddress + ":" + near.localPort;
      const done = (socket: net.Socket) => { clearTimeout(timer); waiting.delete(key); early.delete(key); resolve({ near, far: socket, key }); };
      const first = early.get(key);
      if (first) done(first); else waiting.set(key, done);
    });
  });

  const running = new Map<string, () => void>();
  /** Lets `stop` end this connection: with a page when the device is still waiting for its first answer, else at once. */
  function watch(key: string, near: net.Socket, device: net.Socket | null) {
    running.set(key, () => {
      if (device && !near.bytesRead) device.end(BLOCKED, () => near.destroy());
      else near.destroy();
    });
    near.once("close", () => running.delete(key));
  }
  /** Carries both directions. When either side fails, both close. */
  function join(a: net.Socket, b: net.Socket) {
    const end = () => { a.destroy(); b.destroy(); };
    for (const s of [a, b]) s.setTimeout(IDLE, end).setNoDelay(true);
    let open = 2;
    const over = (error?: Error | null) => { if (error || !--open) end(); };
    const tap = () => new Transform({ transform(data, _e, next) { opts.inner.tap!(data); next(null, data); } });
    if (opts.inner.tap) { pipeline(a, tap(), b, over); pipeline(b, tap(), a, over); }
    else { pipeline(a, b, over); pipeline(b, a, over); }
  }

  const connected = (socket: net.Socket, event: "connect" | "secureConnect") => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => socket.destroy(Error("no answer")), CONNECT_WAIT);
    socket.once(event, () => { clearTimeout(timer); resolve(); }).once("error", (e) => { clearTimeout(timer); reject(e); }).once("close", () => { clearTimeout(timer); reject(Error("closed")); });
  });
  const hello = (client: net.Socket) => new Promise<{ data: Buffer; hello: ReturnType<typeof readHello> }>((resolve) => {
    let data = Buffer.alloc(0);
    const finish = (result: ReturnType<typeof readHello>) => { clearTimeout(timer); client.off("data", read).off("end", stop).off("close", stop).pause(); resolve({ data, hello: result }); };
    const stop = () => finish("other");
    const read = (part: Buffer) => {
      data = Buffer.concat([data, part]);
      const result = readHello(data);
      if (result !== "more") finish(result); else if (data.length > MAX_HELLO * 2) finish("other");
    };
    // Mail and similar protocols wait for the server to speak first.
    const timer = setTimeout(stop, HELLO_WAIT);
    client.on("data", read).on("end", stop).on("close", stop).resume();
  });

  async function handle(client: net.Socket) {
    track(client);
    const to = opts.target(client), from = client.remoteAddress, port = client.remotePort ?? 0;
    if (!to || !from) return void client.destroy();
    const first = await hello(client);
    if (client.destroyed) return;
    if (first.data.length) client.unshift(first.data);
    const host = typeof first.hello === "string" ? null : first.hello.host;
    const say = (action: TlsReport["action"], reason: string | null = null, inner: string | null = null) => opts.report({ client: from, port, address: to.address, to: to.port, host, action, reason, inner });

    const untouched = async (reason: string) => {
      const site = track(opts.dial(to, from));
      const [legs] = await Promise.all([leg(from), connected(site, "connect")]);
      say("bypassed", reason, legs.key);
      watch(legs.key, legs.near, null);
      join(client, legs.near);
      join(legs.far, site);
    };
    if (typeof first.hello === "string") return untouched("not_tls");
    if (!host) return untouched("no_name");
    const why = opts.bypass(host);
    if (why) return untouched(why);

    // HTTP/1.1 is the form the engine's rules cover best. A client that can't speak it keeps its own choice.
    const { alpn } = first.hello, ALPNProtocols = alpn.includes("http/1.1") ? ["http/1.1"] : alpn;
    const site = track(tls.connect({ socket: opts.dial(to, from), servername: host, rejectUnauthorized: false, ...(opts.roots ? { ca: opts.roots } : {}), ...(ALPNProtocols.length ? { ALPNProtocols } : {}) }));
    try { await connected(site, "secureConnect"); } catch { say("unreachable"); site.destroy(); return void client.destroy(); }
    if (!site.authorized) {
      const problem = String((site.authorizationError as unknown as { code?: string })?.code ?? site.authorizationError);
      site.destroy();
      if (opts.badCertificates === "pass") return untouched("bad_certificate");
      say("bad_certificate", problem.slice(0, 80));
      return void client.destroy();
    }
    const device = track(new tls.TLSSocket(client, { isServer: true, secureContext: contextFor(host), ...(site.alpnProtocol ? { ALPNProtocols: [site.alpnProtocol] } : {}) }));
    device.allowHalfOpen = true;
    const trusted = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), CONNECT_WAIT);
      const answer = (ok: boolean) => () => { clearTimeout(timer); resolve(ok); };
      device.once("secure", answer(true)).once("error", answer(false)).once("close", answer(false)).once("end", answer(false));
      client.once("close", answer(false));
    });
    if (!trusted) { say("refused"); device.destroy(); return void site.destroy(); }
    const legs = await leg(from);
    say("inspected", null, legs.key);
    // The page is an HTTP/1.1 answer, so not on mail ports and not where HTTP/2 was agreed.
    watch(legs.key, legs.near, site.alpnProtocol !== "h2" && WEB.includes(to.port) ? device : null);
    join(device, legs.near);
    join(legs.far, site);
  }

  opts.server.on("connection", (client: net.Socket) => void handle(client).catch(() => client.destroy()));
  return { stop: (inner) => running.get(inner)?.(), close: async () => {
    for (const s of sockets) s.destroy();
    await Promise.all([opts.server, far].map((s) => new Promise((r) => s.close(r))));
  } };
}
