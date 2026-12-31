"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { api } from "../../lib/api";
import { networksOf, type Plan, type Preview, type State } from "../../lib/gateway";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import Drawer from "../Drawer";
import type { Area } from "../wifi/shared";
import { putInArea } from "./areas";

export const GATEWAY = "/api/network/gateway";
type Action = "saveDraft" | "deleteDraft" | "preview" | "apply" | "confirm" | "revert";
type Gateway = {
  state?: State; plan?: Plan; error: string; busy: boolean; locked: boolean; dirty: boolean;
  /** Changes a copy of the plan. Nothing reaches the network until it is reviewed and applied. */
  unsaved: boolean; saveDraft: () => Promise<boolean>; failed: string;
  update: (change: (d: Plan) => void) => void;
  /** Asks the gateway, and passes its refusal on. The pages use the bar below instead. */
  act: (action: Action) => Promise<Preview | State>;
  /** The service area chosen for a network that isn't live yet, by network id. */
  areaWish: Record<string, string>; wishArea: (id: string, area: string | null) => void;
  replace: (plan: Plan) => void; load: () => Promise<void>; importFile: (file: File) => Promise<void>; openVersion: (id: string, name: string) => Promise<void>;
};
const Context = createContext<Gateway | null>(null);
export const useGateway = () => useContext(Context)!;

/** One set of network edits shared by every page, so a VLAN, its policy and its line rule go live together. */
export default function GatewayProvider({ children }: { children: React.ReactNode }) {
  const { token, can } = useCmsAuth();
  const mine = can("network.manage");
  const [state, setState] = useState<State>(), [plan, setPlan] = useState<Plan>(), [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [failed, setFailed] = useState(""), [now, setNow] = useState(0);
  // An older answer must never replace a newer one.
  const turn = useRef(0);

  const load = useCallback(async () => {
    if (!token) return;
    const mineTurn = ++turn.current;
    setBusy(true);
    try {
      const next = await api<State>(token, GATEWAY);
      if (mineTurn !== turn.current) return;
      // A gateway nobody has edited since the first release has no policy list at all.
      next.config.rules ??= [];
      setState(next); setPlan(next.config); setPreview(undefined); setError(""); setFailed(""); setNow(Date.now());
    } catch (e) { if (mineTurn === turn.current) setError((e as Error).message); }
    finally { setBusy(false); }
  }, [token]);
  // A refreshed access token must not reset local edits to the running configuration.
  useEffect(() => { if (mine && !state) void load(); }, [mine, load, state]);

  const pending = state?.pending ?? null;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      // The gateway undoes the change by itself. Read what it went back to.
      if (Date.now() > pending.deadline + 2500 && !busy) void load();
    }, 1000);
    return () => clearInterval(timer);
  }, [pending, busy, load]);

  const draft = state?.draft ?? null;
  const same = useMemo(() => !!draft && !draft.stale && JSON.stringify(plan) === JSON.stringify(draft.plan), [draft, plan]);
  const dirty = useMemo(() => !!state && JSON.stringify(plan) !== JSON.stringify(state.config), [state, plan]);
  const unsaved = dirty && !same;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const [areaWish, setAreaWish] = useState<Record<string, string>>({});
  const wishArea = useCallback((id: string, area: string | null) => setAreaWish((old) => { const { [id]: _, ...rest } = old; return area ? { ...rest, [id]: area } : rest; }), []);
  // Areas only take networks that exist, so a choice waits until the change is kept. One for a network that was given up is dropped.
  useEffect(() => {
    if (!token || !state || pending || dirty || !Object.keys(areaWish).length) return;
    setAreaWish({});
    void (async () => {
      for (const n of networksOf(state.config)) if (areaWish[n.id])
        await api<Area[]>(token, "/api/wifi/areas").then((areas) => putInArea(token, areas, n, areaWish[n.id])).catch((e) => setFailed(`The service area of ${n.name} was not saved. ${(e as Error).message}`));
    })();
  }, [token, state, pending, dirty, areaWish]);

  const replace = useCallback((next: Plan) => { setPlan(next); setPreview(undefined); setFailed(""); }, []);
  const update = useCallback((change: (d: Plan) => void) => {
    setPlan((old) => { const d = structuredClone(old!); change(d); return d; });
    setPreview(undefined); setFailed("");
  }, []);

  const ask = async (action: Action) => {
    if (!token || !state) throw Error("The network settings aren’t loaded.");
    turn.current++;
    setBusy(true);
    try {
      const body = {
        action, base: state.base, plan: pending || action === "deleteDraft" ? undefined : plan, changeId: pending?.id,
        draftId: action === "saveDraft" || action === "deleteDraft" ? draft?.id : undefined,
      };
      if (action === "preview") return await api<Preview>(token, GATEWAY, { method: "POST", body });
      const next = await api<State>(token, GATEWAY, { method: "POST", body });
      setState(next);
      if (action === "saveDraft") setPlan(next.draft!.plan);
      else if (action !== "deleteDraft" || same) setPlan(next.config);
      setPreview(undefined); setNow(Date.now());
      return next;
    } finally { setBusy(false); }
  };
  const latest = useRef(ask);
  useEffect(() => { latest.current = ask; });
  const act = useCallback((action: Action) => latest.current(action), []);
  async function send(action: Action): Promise<boolean> {
    if (!token || !state || busy) return false;
    if (action === "saveDraft" && draft && !confirm("Replace the draft saved by " + draft.actor + "?")) return false;
    if (action === "deleteDraft" && !confirm("Delete this saved draft? The network stays as it is.")) return false;
    setFailed("");
    try {
      const answer = await ask(action);
      if (action === "preview") setPreview(answer as Preview);
      return true;
    } catch (e) { setFailed((e as Error).message); return false; }
  }
  // The gateway checks a file before it reaches the screen. It opens as edits, and nothing is applied.
  const open = useCallback(async (name: string, read: () => Promise<Plan | null>) => {
    if (!token || !state) return;
    if (unsaved && !confirm("Replace your changes with " + name + "?")) return;
    setBusy(true); setFailed("");
    try {
      const imported = await read();
      if (!Array.isArray(imported?.ports)) throw Error("This is not a gateway settings file.");
      const result = await api<Preview>(token, GATEWAY, { method: "POST", body: { action: "preview", base: state.base, plan: imported } });
      setPlan(imported); setPreview(result);
    } catch (e) { setFailed(name[0].toUpperCase() + name.slice(1) + " was not opened. " + (e as Error).message); }
    finally { setBusy(false); }
  }, [token, state, unsaved]);
  const importFile = useCallback((file: File) => open(file.name, () => file.text().then(JSON.parse).catch(() => null)), [open]);
  const openVersion = useCallback((id: string, name: string) => open(name, async () => (await api<{ plan: Plan }>(token!, GATEWAY + "/version", { method: "POST", body: { id } })).plan), [open, token]);

  const drafts = useRef(send);
  useEffect(() => { drafts.current = send; });
  const saveDraft = useCallback(() => drafts.current("saveDraft"), []);
  const value = useMemo<Gateway>(() => ({ state, plan, error, busy, locked: busy || !!pending, dirty, update, act, areaWish, wishArea, replace, load, importFile, openVersion, unsaved, saveDraft, failed }),
    [state, plan, error, busy, pending, dirty, update, act, areaWish, wishArea, replace, load, importFile, openVersion, unsaved, saveDraft, failed]);
  const left = pending ? Math.max(0, Math.ceil((pending.deadline - now) / 1000)) : 0;
  const ready = !!plan && plan.ports.length >= 3;

  return <Context.Provider value={value}>
    {children}
    {pending ? <div className="cx-bar cx-bar-warn" role="alert">
      <ShieldAlert size={20} aria-hidden />
      <div><strong>{left ? `Keep these network changes? They undo in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "Undoing the change…"}</strong>
        <span>Started by {pending.actor}. Check that staff and guests are online first.</span><span>Keep changes to save permanently. An interrupted trial rolls back on startup.</span>{failed && <span className="cx-bar-error">{failed}</span>}</div>
      <button type="button" className="btn" disabled={busy} onClick={() => send("revert")}>Undo now</button>
      <button type="button" className="btn btn-primary" disabled={busy || !left} onClick={() => send("confirm")}>Keep changes</button>
    </div> : (dirty || failed || draft) && state ? <div className="cx-bar" role="status">
      <div><strong>{same ? "Draft saved on gateway" : dirty ? "Unsaved network changes" : draft ? (draft.stale ? "A saved draft is out of date" : "A saved draft is waiting") : failed.startsWith("The service area") ? "The network is kept" : "Nothing was changed"}</strong>
        {failed ? <span className="cx-bar-error" role="alert">{failed}</span>
          : <span>{draft && (!dirty || same) ? `Saved by ${draft.actor}, ${new Date(draft.time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : "The network keeps its current settings until you apply."}</span>}</div>
      {!dirty && draft && !draft.stale && <button type="button" className="btn" disabled={busy} onClick={() => replace(draft.plan)}>Open draft</button>}
      {draft && (!dirty || same) && <button type="button" className="btn" disabled={busy} onClick={() => send("deleteDraft")}>Delete draft</button>}
      {!dirty && failed && !draft && <button type="button" className="btn" onClick={() => setFailed("")}>Dismiss</button>}
      {dirty && <button type="button" className="btn" disabled={busy} onClick={() => { if (same || confirm("Discard your network changes?")) replace(state.config); }}>{same ? "Close draft" : "Discard"}</button>}
      {unsaved && <button type="button" className="btn" disabled={busy || !ready} onClick={() => send("saveDraft")}>Save draft</button>}
      {dirty && <button type="button" className="btn btn-primary" disabled={busy || !ready} onClick={() => send("preview")}>{busy ? "Checking…" : "Review and apply"}</button>}
    </div> : null}
    {preview && !pending && state && <Drawer title="Review network changes" onClose={() => setPreview(undefined)}>
      <ul className="cx-changes">{preview.changes.map((v, i) => <li key={i}>{v}</li>)}</ul>
      <p className="notice">{state.simulation ? "This server has no gateway hardware. Changes go to a simulator." : "This can disconnect the hotel for a moment. Keep someone near the device."}{" "}
        After you apply, you have two minutes to keep the change. If you do nothing, it undoes itself.</p>
      {failed && <p className="notice notice-error" role="alert">{failed}</p>}
      <div className="cx-actions"><button type="button" className="btn" onClick={() => setPreview(undefined)}>Back to editing</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send("apply")}>{busy ? "Applying…" : state.simulation ? "Apply to simulator" : "Apply"}</button></div>
      <details className="cx-details"><summary>Network files this writes</summary>{preview.files.map((f) => <pre key={f.filename}>{f.filename + "\n" + f.content}</pre>)}</details>
      <details className="cx-details"><summary>Firewall rules this writes</summary><pre>{preview.firewall}</pre></details>
    </Drawer>}
  </Context.Provider>;
}

/** Live link, line and traffic readings. Kept apart from the plan so a refresh never touches someone's edits. */
export function useLive(every = 5000) {
  const { token } = useCmsAuth();
  const [[current, previous], setSamples] = useState<[State?, State?]>([]);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!token) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          const next = await api<State>(token, GATEWAY);
          if (!stopped) { setSamples(([last]) => [next, last]); setStale(false); }
        } catch { if (!stopped) setStale(true); }
      }
      if (!stopped) timer = setTimeout(poll, every);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [token, every]);
  return { current, previous, stale };
}
