"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { usePoll } from "../console/bits";
import { GATEWAY, useGateway } from "./GatewayProvider";
import { Panel, Table, WithPlan } from "./kit";

/** Mirrors network-config-service/src/guest-check.ts. */
type Check = { id: string; ok: boolean | null; say: string; ms?: number; tried?: number };
type Network = { id: string; name: string; signIn: boolean; checkedAt?: number; recoveredAt?: number; retryAt?: number; state: "ok" | "failed" | "skipped"; say: string; since: number | null; history: [number, 0 | 1 | null][]; checks: Check[] };
type Report = { running: boolean; next: number; last: { at: number; why: "start" | "hour" | "change" | "asked" | "retry"; read: boolean; networks: Network[] } | null; servers?: { at: number; searched: string[]; found: { network: string; name: string; mac: string; address: string; own: boolean }[] } | null };
const PATH = GATEWAY + "/guest-check", SAMPLES = 48;
const STEP: Record<string, string> = { address: "Gets an address", names: "Finds websites", page: "Sees the sign-in page", closed: "Stays offline until sign-in", internet: "Verifies HTTPS", staff: "Inside doors of this device", devices: "TVs, Chromecasts and staff devices", control: "Staff controls, pretending to be the console", space: "Addresses left for others" };
const WHY = { retry: "automatic recheck", start: "when this device started", hour: "the hourly test", change: "after a network change", asked: "asked for by staff" };
/** What an attacker on the guest Wi-Fi would try. */
const ATTACKS = ["closed", "staff", "devices", "control"];
const AROUND = "Internet without signing in";
const when = (at: number) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const took = (ms: number) => (ms < 1000 ? Math.max(1, Math.round(ms)) + " ms" : (ms / 1000).toFixed(1) + " s");
const mark = (ok: boolean | null) => (ok === null ? ["", "Unverified"] : ok ? ["status-online", "Works"] : ["status-offline", "Fails"]);

/** Network → Guest test: what a new guest's phone meets on each network. */
export default function GuestTest() {
  return <WithPlan>{() => <Results />}</WithPlan>;
}
function Results() {
  const { token } = useCmsAuth(), simulation = useGateway().state!.simulation;
  const [turn, again] = useState(0), [asked, setAsked] = useState<{ before: number } | null>(null), [bad, setBad] = useState("");
  const answer = usePoll<{ report: Report | null }>(simulation ? null : PATH + "?n=" + turn, asked ? 2000 : 30_000);
  const report = answer?.report, last = report?.last, waiting = !!asked || !!report?.running;
  useEffect(() => { if (asked && report && !report.running && report.last?.why !== "retry" && (report.last?.at ?? 0) > asked.before) setAsked(null); }, [asked, report]);
  useEffect(() => {
    if (!asked) return;
    const timer = window.setTimeout(() => {
      setAsked(null);
      setBad("Still waiting for the appliance. Check the latest results before trying again.");
    }, 120_000);
    return () => window.clearTimeout(timer);
  }, [asked]);
  if (simulation) return <Panel title="Guest test"><div className="empty"><p>The local simulator has no guest network to test. On the real device, a pretend guest joins every guest network each hour.</p></div></Panel>;
  if (!answer) return <Panel title="Guest test"><div className="empty">{answer === null ? <p role="alert">The guest test can’t be read right now.</p> : "Loading…"}</div></Panel>;
  const test = async () => {
    setBad("");
    try { await api(token!, PATH, { method: "POST", body: {} }); setAsked({ before: last?.at ?? 0 }); again((n) => n + 1); } catch (e) { setBad((e as Error).message); }
  };
  const attacks = (last?.networks ?? []).flatMap((n) => n.checks.filter((c) => ATTACKS.includes(c.id)).map((c) => ({ ...c, network: n.name })));
  // An older appliance image doesn't count its attempts.
  const counted = attacks.some((c) => c.tried !== undefined), through = attacks.filter((c) => c.ok === false), tried = attacks.reduce((n, c) => n + (c.ok === null ? 0 : c.tried ?? 0), 0);
  const nets = last?.networks ?? [], failed = nets.filter((n) => n.state === "failed").length, passed = nets.filter((n) => n.state === "ok").length, tested = nets.filter((n) => n.state !== "skipped").length;
  return <>
    {bad && <p className="notice notice-error" role="alert">{bad}</p>}
    {!report && <p className="notice notice-error" role="alert">The pretend guest has stopped, so nothing here is confirmed. If this stays, contact support.</p>}
    {last && !last.read && <p className="notice notice-error" role="alert">The network settings couldn’t be read, so nothing was tested.</p>}
    <Panel title={waiting ? "Testing now…" : !last ? "Not tested yet" : !last.read ? "Settings unavailable" : !nets.length ? "No guest networks" : `${passed} passed · ${failed} failed · ${nets.length - passed - failed} unverified`}
      note={last ? `Last test ${when(last.at)}, ${WHY[last.why]}. All networks are checked hourly and after changes.` : "The first test runs a few minutes after this device starts."}
      action={<button type="button" className="btn btn-primary btn-sm" disabled={waiting || !report} onClick={() => void test()}>{waiting ? "Testing…" : "Test now"}</button>}>
      <p className="cx-pad cx-hint">Tests run from the gateway. They check the portal before sign-in or HTTPS on open networks. They don’t test access points, switches or a guest login.</p>
    </Panel>
    {counted && <Panel title={through.length ? `A guest can break in, on ${new Set(through.map((c) => c.network)).size} of ${tested} ${tested === 1 ? "network" : "networks"}` : `${tried} break-in attempts, and none got through`}
      note="After each test, the pretend guest does what an attacker on the guest Wi-Fi would do, without signing in. It opens a connection and hangs up, and guesses no password.">
      <Table head={["It tried to reach", "Network", "Result", "Attempts", "What happened"]} empty="">{[...attacks].sort((a, b) => Number(b.ok === false) - Number(a.ok === false)).map((c) => <tr key={c.network + c.id} style={{ cursor: "default" }}>
        <td className="eq-text">{c.id === "closed" ? AROUND : STEP[c.id]}</td><td>{c.network}</td><td><span className={"status " + (c.ok === null ? "" : c.ok ? "status-online" : "status-offline")}>{c.ok === null ? "Not tried" : c.ok ? "Kept out" : "Got through"}</span></td>
        <td className="cx-num">{c.ok === null || c.tried === undefined ? "—" : c.tried}</td><td className="eq-text">{c.say}</td></tr>)}</Table>
      <p className="cx-pad cx-hint">It can’t test guests against each other on one access point, a stolen password, or a fault in a TV itself. Have a specialist test the hotel as well.</p>
    </Panel>}
    {report?.servers !== undefined && <Panel title={!report.servers ? "Other address servers aren’t known" : report.servers.found.length ? "Someone else hands out addresses" : "Nobody else hands out addresses"}
      note={report.servers ? `${report.servers.searched.length} ${report.servers.searched.length === 1 ? "network" : "networks"} searched ${when(report.servers.at)}. It runs every five minutes.` : "The last search didn’t work. It is tried again in five minutes."}>
      {report.servers?.found.length ? <Table head={["Network", "What was found", "Hardware address"]} empty="">{report.servers.found.map((f) => <tr key={f.network + f.mac} style={{ cursor: "default" }}><td>{f.name}</td>
        <td className="eq-text">{f.own ? "A cable makes a loop, or joins two networks" : `Another device, at ${f.address}`}</td><td className="mono">{f.mac}</td></tr>)}</Table> : null}
      <p className="cx-pad cx-hint">A guest’s own router can take the internet away from other rooms. Decide what happens under <Link href="/review">Review</Link>, or let its socket be <Link href="/review/automatic">switched off automatically</Link>.</p>
    </Panel>}
    {nets.map((n) => <Panel key={n.id} title={n.name} note={<>{n.say}{n.state === "failed" && n.since && <> Since {when(n.since)}.</>}</>} action={<Strip history={n.history} />}>
      {n.checkedAt && <p className="cx-pad cx-hint">
        Checked {when(n.checkedAt)}
        {n.retryAt && <> · Automatic recheck {when(n.retryAt)}</>}
        {n.recoveredAt && <> · Recovery confirmed {when(n.recoveredAt)}</>}
      </p>}
      {!!n.checks.length && <Table head={["A new guest", "Result", "Took", "What happened"]} empty="">{n.checks.filter((c) => !counted || !ATTACKS.includes(c.id)).map((c) => { const [tone, word] = mark(c.ok); return <tr key={c.id} style={{ cursor: "default" }}>
        <td>{STEP[c.id] ?? c.id}</td><td><span className={"status " + tone}>{word}</span></td><td className="cx-num">{c.ms === undefined ? "—" : took(c.ms)}</td><td className="eq-text">{c.say}</td></tr>; })}</Table>}
    </Panel>)}
    {last?.read && !nets.length && <Panel title="No guest network"><div className="empty"><p>Add one under Networks and VLANs. It is tested by itself.</p></div></Panel>}
  </>;
}

/** The last 48 tests, oldest first. */
function Strip({ history }: { history: Network["history"] }) {
  const known = history.filter(([, ok]) => ok !== null), good = known.filter(([, ok]) => ok).length;
  return <div className="eq-days"><span aria-hidden>{Array.from({ length: SAMPLES }, (_, i) => { const h = history[history.length - SAMPLES + i]; return <i key={i} data-state={!h || h[1] === null ? "none" : h[1] ? "ok" : "bad"} title={h && when(h[0]) + (h[1] === null ? ", not tested" : h[1] ? ", worked" : ", failed")} />; })}</span>
    <small>{known.length ? `${good} of ${known.length} verified tests passed` : "No verified tests"}{history.length > known.length && ` · ${history.length - known.length} unverified`}</small></div>;
}
