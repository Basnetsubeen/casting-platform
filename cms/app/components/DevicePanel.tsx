"use client";

import { localDateTime as time, localTime as clock } from "../lib/local-time";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { UPDATE_STEP, type UpdateStep } from "../lib/updates";
import { Device3d, use3d } from "./scene/View";
import s from "./security.module.css";
import d from "./device.module.css";

type Light = { state: string; label: string; colour: string; signal: string; meaning: string };
type Port = {
  id: string; role: string; light: "ok" | "attention" | "lost" | "off" | "absent"; text: string; fix?: string; devices: number | null; mbpsIn: number | null; mbpsOut: number | null;
  neighbour: { device: string; port: string; description: string } | null; module: { maker: string; model: string; receiveDbm: number | null; weak: boolean } | null;
};
type Bucket = { at: number; checks: number; failed: number; ms: number | null };
type Status = {
  light: Light & { fitted: boolean }; legend: Light[]; problems: { id: string; what: string; fix: string; port?: string }[]; ports: Port[];
  internet: { state: "ok" | "names" | "down" | "unknown"; latencyMs: number | null; checkedAt: number | null; history?: Bucket[] };
  heat: { name: string; celsius: number; limit: number }[]; uptimeSeconds: number; release: string | null; memoryFree: number | null; diskFree: number | null; pinSet: boolean;
  stopped?: { back: number; minutes: number; froze: boolean } | null; watchdog?: boolean;
  update?: { step: UpdateStep; version: string | null; problem: string | null; percent: number | null; restart: { from: number; to: number } | null } | null;
};
type Step = { name: string; ok: boolean; detail: string };
type Data = { status: Status; history: { at: number; kind: string; text: string }[] };

const ROLE: Record<string, string> = { WAN: "Internet", HOTSPOT: "Guest Wi-Fi", VLAN_TRUNK: "Shared (VLANs)", IPTV: "TV headend", CORPORATE: "Staff network", PMS: "Booking system", LAN: "Private LAN", MGMT: "Management", PAIR: "Spare device", SPARE: "Not used" };
const PORT_WORD = { ok: "Working", attention: "Needs attention", lost: "No link", off: "Empty", absent: "Not fitted" } as const;
const INTERNET = { ok: "Works", names: "Website names fail", down: "No answer", unknown: "Not checked yet" } as const;
const uptime = (n: number) => n >= 86_400 ? `${Math.floor(n / 86_400)} d ${Math.floor((n % 86_400) / 3600)} h` : `${Math.floor(n / 3600)} h ${Math.floor((n % 3600) / 60)} min`;
const number = (id: string) => id.replace("port", "");

function Lamp({ light, size = 16 }: { light: Pick<Light, "colour" | "signal" | "state">; size?: number }) {
  return <span className={d.lamp} data-colour={light.colour} data-signal={light.state === "locate" ? "fast" : light.signal.split(" ")[0].toLowerCase()} style={{ width: size, height: size }} aria-hidden />;
}

/** One bar for every ten minutes: taller means slower, red means some checks failed, a gap means nothing was measured. */
function InternetDay({ history }: { history: Bucket[] }) {
  const step = 600_000, end = Math.floor(Date.now() / step) * step, by = new Map(history.map((b) => [b.at, b]));
  const bars = Array.from({ length: 144 }, (_, i) => ({ at: end - (143 - i) * step, b: by.get(end - (143 - i) * step) }));
  const total = history.reduce((n, b) => n + b.checks, 0), failed = history.reduce((n, b) => n + b.failed, 0), known = history.filter((b) => b.ms !== null);
  const slowest = Math.max(50, ...known.map((b) => b.ms!));
  return <figure className={d.day}>
    <div className={d.bars} aria-hidden>{bars.map(({ at, b }) => <i key={at} data-state={!b ? "none" : b.failed ? "failed" : "ok"}
      style={b && { height: b.failed === b.checks ? "100%" : Math.max(8, (100 * (b.ms ?? 0)) / slowest) + "%" }}
      title={`${clock(at)}, ${b ? `${b.failed ? `${b.failed} of ${b.checks} checks failed` : "No failures"}${b.ms === null ? "" : `, ${b.ms} ms`}` : "Not measured"}`} />)}</div>
    <div className={d.scale} aria-hidden><span>24 hours ago</span><span>Now</span></div>
    <figcaption>{total ? `${failed ? `${failed} of ${total} checks failed (${Math.max(0.1, Math.round((1000 * failed) / total) / 10)}%)` : `All ${total} checks passed`}. ${known.length ? `Slowest ten minutes: ${Math.max(...known.map((b) => b.ms!))} ms.` : ""}` : "Nothing measured yet."} Red bars had failed checks. Gaps were not measured.</figcaption>
  </figure>;
}

/** Management → Ports, light and console: the same light and port states a person sees standing at the device. */
export default function DevicePanel({ token }: { token: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [chosen, setChosen] = useState("");
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [pin, setPin] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [failed, setFailed] = useState("");
  const [busy, setBusy] = useState("");
  const [wants, want] = use3d(), [broken, breaks] = useState(false), solid = wants === true && !broken;
  const load = useCallback(() => api<Data>(token, "/api/appliance")
    .then((v) => { setData(v); setError(""); })
    .catch((e: Error) => setError(e.message)), [token]);
  useEffect(() => {
    void load();
    const timer = setInterval(load, 5_000);
    return () => clearInterval(timer);
  }, [load]);

  async function act(name: string, work: () => Promise<unknown>, done = "") {
    setBusy(name); setFailed(""); setNote("");
    try { await work(); await load(); setNote(done); return true; }
    catch (e) { setFailed((e as Error).message); return false; }
    finally { setBusy(""); }
  }
  const post = <T,>(path: string, body: unknown, method = "POST") => api<T>(token, "/api/appliance/" + path, { method, body });
  if (!data) return <section className="panel"><div className="panel-head"><h2 className="panel-title">Device and ports</h2></div>
    <div className={s.body}>{error ? <p className="notice notice-error" role="alert">{error}</p> : <p className="muted">Loading…</p>}</div></section>;

  const { status, history } = data, { light } = status;
  const fitted = status.ports.filter((p) => p.light !== "absent");
  const port = fitted.find((p) => p.id === chosen) ?? fitted.find((p) => p.light === "lost" || p.light === "attention") ?? fitted[0];
  const locating = light.state === "locate", { update } = status;

  return <div className={s.root}>
    {error && <p className="notice notice-error" role="alert" style={{ margin: 0 }}>{error} The readings below are old.</p>}
    <section className="panel">
      <div className={d.hero}>
        <Lamp light={light} size={30} />
        <div role="status"><h2 className="panel-title">{light.label}</h2><p className="muted">{light.meaning}</p></div>
        <div className={s.actions}>
          <button type="button" className="btn btn-sm" disabled={!!busy} aria-pressed={locating}
            onClick={() => act("locate", () => post("locate", { minutes: locating ? 0 : 5 }), locating ? "" : "The light blinks blue for five minutes.")}>{locating ? "Stop blinking" : "Find this device"}</button>
          <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => act("test", async () => setSteps(await post<Step[]>("test", {})))}>{busy === "test" ? "Testing…" : "Test the internet"}</button>
        </div>
      </div>
      {!!status.problems.length && <ul className={d.problems}>{status.problems.map((p) => <li key={p.id}><strong>{p.what}</strong><span>{p.fix}</span></li>)}</ul>}
      {steps && <ol className={d.steps} aria-label="Internet test">{steps.map((v) => <li key={v.name}>
        <span className={"status " + (v.ok ? "status-online" : "status-offline")}>{v.ok ? "Passed" : "Failed"}</span><strong>{v.name}</strong><span className="muted">{v.detail}</span></li>)}</ol>}
      {(note || failed) && <p className={"notice" + (failed ? " notice-error" : "")} role={failed ? "alert" : "status"} style={{ margin: "0 20px 18px" }}>{failed || note}</p>}
    </section>

    <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Ports</h2>
        <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>Choose a port for details. The numbers match the ports on the case.</div></div>
        {!broken && wants !== null && !!fitted.length && <button type="button" className="btn btn-sm" aria-pressed={solid} onClick={() => want(!solid)}>3D view</button>}</div>
      {solid && !!fitted.length && <div className={d.solid}><Device3d chosen={port?.id ?? null} pick={setChosen} lost={() => breaks(true)} lamp={{ colour: light.colour, signal: light.state === "locate" ? "fast" : light.signal }}
        jacks={fitted.filter((p) => p.id !== "port8" && p.light !== "absent").map((p) => ({ id: p.id, name: ROLE[p.role] ?? p.role, state: p.light as "ok", usb: p.id === "port7", mbpsIn: p.mbpsIn, mbpsOut: p.mbpsOut }))} /></div>}
      <div className={d.sockets}>{fitted.map((p) => <button key={p.id} type="button" className={d.socket} data-light={p.light} aria-pressed={p.id === port?.id} onClick={() => setChosen(p.id)}>
        <span className={d.jack} aria-hidden><i /></span>
        <strong>{number(p.id)}</strong><span>{ROLE[p.role] ?? p.role}</span><small>{PORT_WORD[p.light]}</small></button>)}</div>
      {!port && <div className={s.body}><p className="muted">The network service didn’t answer, so the ports can’t be shown. Look for a stopped service above, or open Service monitor.</p></div>}
      {port && <div className={s.body}>
        <p><strong>Port {number(port.id)}:</strong> {port.text}{port.fix && <span className={s.hint} style={{ fontSize: 14 }}>{port.fix}</span>}</p>
        <dl className={s.facts}>
          <div><dt>Used for</dt><dd>{ROLE[port.role] ?? port.role}</dd></div>
          <div><dt>Devices heard</dt><dd>{port.devices ?? "Not measured"}</dd></div>
          <div><dt>In / out</dt><dd>{port.mbpsIn == null ? "Not measured" : `${port.mbpsIn} / ${port.mbpsOut ?? 0} Mbps`}</dd></div>
          <div><dt>Plugged into</dt><dd>{port.neighbour ? [port.neighbour.device, port.neighbour.port].filter(Boolean).join(", socket ") : "Not announced"}</dd></div>
          {port.module && <div><dt>Fibre module</dt><dd>{[[port.module.maker, port.module.model].filter(Boolean).join(" "), port.module.receiveDbm != null && `receives ${port.module.receiveDbm} dBm${port.module.weak ? " (weak)" : ""}`].filter(Boolean).join(", ") || "Fitted"}</dd></div>}
        </dl>
        <div className={s.actions}><button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => act("port", () => post("locate", { minutes: 1, portId: port.id }), `Port ${number(port.id)} blinks for 30 seconds.`)}>Blink this port’s light</button>{port.id !== "port8" && <Link className="btn btn-sm" href={"/network/interfaces?open=" + port.id}>Port settings</Link>}</div>
      </div>}
    </section>

    {update?.step === "waiting" && <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Release {update.version} is ready</h2>
        <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{update.restart ? `The device restarts by itself between ${time(update.restart.from * 1000)} and ${new Date(update.restart.to * 1000).toLocaleTimeString([], { timeStyle: "short" })}.` : "The device restarts by itself at night."} Wi-Fi, TV and casting stop for a few minutes.</div></div>
        <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => confirm("Restart now? Wi-Fi, TV and casting stop for a few minutes for every guest.") && void act("update", () => post("update", {}), "The device is restarting. This page comes back by itself.")}>{busy === "update" ? "Restarting…" : "Restart now"}</button></div></section>}

    <section className="panel">
      <div className="panel-head"><h2 className="panel-title">Internet, last 24 hours</h2></div>
      <div className={s.body}><InternetDay history={status.internet.history ?? []} /></div>
    </section>

    <section className="panel">
      <div className="panel-head"><h2 className="panel-title">Device</h2></div>
      <div className={s.body}><dl className={s.facts}>
        <div><dt>Internet</dt><dd>{INTERNET[status.internet.state]}{status.internet.state === "ok" && status.internet.latencyMs != null && ` (${status.internet.latencyMs} ms)`}</dd></div>
        <div><dt>On for</dt><dd>{uptime(status.uptimeSeconds)}</dd></div>
        {status.stopped && <div><dt>Last stopped by itself</dt><dd>{new Date(status.stopped.back).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}, {status.stopped.froze ? "it froze" : `off for up to ${status.stopped.minutes} min`}</dd></div>}
        {status.watchdog !== undefined && <div><dt>Restarts itself if frozen</dt><dd>{status.watchdog ? "Yes" : "This board can’t"}</dd></div>}
        <div><dt>Version</dt><dd>{status.release ?? "Not reported"}</dd></div>
        {update && <div><dt>System update</dt><dd>{UPDATE_STEP[update.step][0]}{update.version && update.step !== "idle" && `, ${update.version}`}{update.percent !== null && ` (${update.percent}%)`}{update.problem && <span className={s.hint}>{update.problem}</span>}</dd></div>}
        <div><dt>Free storage</dt><dd>{status.diskFree == null ? "Not measured" : status.diskFree + "%"}</dd></div>
        <div><dt>Free memory</dt><dd>{status.memoryFree == null ? "Not measured" : status.memoryFree + "%"}</dd></div>
        {status.heat.map((h) => <div key={h.name}><dt>{h.name} heat</dt><dd>{h.celsius} °C of {h.limit} °C</dd></div>)}
        <div><dt>Status light</dt><dd>{light.fitted ? "Connected" : "Not connected"}</dd></div>
      </dl></div>
    </section>

    <section className="panel">
      <div className="panel-head"><div><h2 className="panel-title">Working at the device</h2>
        <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>These work when this console doesn’t.</div></div></div>
      <div className={s.body}>
        <dl className={d.ways}>
          <div><dt>Management port</dt><dd>Plug in a laptop and open <code>http://10.254.254.1</code>. It needs no internet.</dd></div>
          <div><dt>Console port</dt><dd>Connect the console cable at 115200 baud. A menu opens.</dd></div>
          <div><dt>Reset button</dt><dd>Hold 3 to 10 seconds, until the light is blue, to restart. Hold 15 seconds, until it blinks red, to erase guests, settings and media. Let go to choose.</dd></div>
        </dl>
        <form className={d.pin} onSubmit={(e) => { e.preventDefault(); void act("pin", () => post("pin", { pin }, "PUT"), "PIN saved.").then((ok) => ok && setPin("")); }}>
          <label className="field"><span>{status.pinSet ? "Change the console PIN" : "Set a console PIN"}</span>
            <input className="input" type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{6,12}" title="6 to 12 digits" required value={pin} onChange={(e) => setPin(e.target.value)} />
            <span className={s.hint}>6 to 12 digits. The console menu asks for it before it resets the network ports.</span></label>
          <button className="btn btn-sm" disabled={!!busy}>Save PIN</button>
          {status.pinSet && <button type="button" className="btn btn-sm" disabled={!!busy} onClick={() => act("pin", () => post("pin", { pin: null }, "PUT"), "PIN removed.")}>Remove PIN</button>}
        </form>
      </div>
    </section>

    <section className="panel">
      <div className="panel-head"><h2 className="panel-title">What the light means</h2></div>
      <ul className={d.legend}>{status.legend.map((l) => <li key={l.state}><Lamp light={l} /><strong>{l.label}</strong><span className="muted">{l.colour[0].toUpperCase() + l.colour.slice(1)}, {l.signal.toLowerCase()}. {l.meaning}</span></li>)}</ul>
    </section>

    <section className="panel">
      <div className="panel-head"><h2 className="panel-title">Recent changes</h2></div>
      {history.length ? <ol className={d.history}>{history.slice(0, 50).map((h, i) => <li key={h.at + "-" + i}><span>{h.text}</span><time className="muted" dateTime={new Date(h.at).toISOString()}>{time(h.at)}</time></li>)}</ol> : <div className="empty">Nothing has changed yet.</div>}
    </section>
  </div>;
}
