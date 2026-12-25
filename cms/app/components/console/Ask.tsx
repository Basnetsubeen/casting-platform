"use client";

import { ArrowRight, Search, Sparkles, Tv } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { dm, type Device } from "../../hooks/useDeviceManager";
import { api } from "../../lib/api";
import { mayLeave } from "../../lib/leave";
import { asks, findDevices, type Reply } from "../../lib/live";
import { search } from "../../lib/products";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { useLive, useLook, type Look } from "./Live";

const IDEAS = ["What is wrong right now?", "Is casting working?", "Is the internet OK?"];
const WHY = { declined: "Claude declined to answer this. The hotel’s own answer is above.", unavailable: "Claude can’t be reached right now. The hotel’s own answer is above.", key: "Claude didn’t accept this hotel’s key. The person who installed it can replace it." };

/** Finds pages, rooms and devices, and answers questions about the hotel. "/" or ⌘K opens it. */
export default function Ask() {
  const { can, token } = useCmsAuth(), router = useRouter(), { found } = useLive(), [, look] = useLook();
  const [open, setOpen] = useState(false), [text, setText] = useState(""), [at, setAt] = useState(0), [devices, setDevices] = useState<Device[]>([]);
  const [asked, setAsked] = useState<{ question: string; reply?: Reply; more?: Reply; busy?: "rules" | "claude"; error?: string } | null>(null);
  const box = useRef<HTMLDialogElement>(null), see = can("devices.view"), may = see || can("network.manage") || can("system.view");
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey), slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]");
      if (!k && !slash) return;
      e.preventDefault(); setOpen(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!open) { box.current?.close(); return; }
    box.current?.showModal();
    if (see && token) dm<Device[]>(token, "/devices").then(setDevices, () => undefined);
  }, [open, see, token]);

  const close = () => { setOpen(false); setText(""); setAt(0); setAsked(null); };
  const show = (l: Look) => { close(); look(l); };
  const ask = async (question: string, deeper = false) => {
    setText(question); setAsked((a) => (deeper && a ? { ...a, busy: "claude", error: undefined } : { question, busy: "rules" }));
    try {
      const reply = await api<Reply>(token!, "/api/ops/ask", { method: "POST", body: { question, ...(deeper ? { deeper } : {}) } });
      setAsked((a) => a?.question !== question ? a : deeper ? { ...a, busy: undefined, more: reply } : { question, reply });
    } catch (e) { setAsked((a) => a?.question !== question ? a : { ...a, busy: undefined, error: (e as Error).message }); }
  };
  type Row = { key: string; icon: React.ReactNode; label: string; where: string; run: () => void };
  const rows = useMemo<Row[]>(() => {
    const q = text.trim(), question = may && q.length > 2 ? [{ key: "ask", icon: <Sparkles size={16} aria-hidden />, label: `Ask: ${q}`, where: "Answered from live readings", run: () => void ask(q) }] : [];
    if (!q) return may ? IDEAS.map((i) => ({ key: i, icon: <Sparkles size={16} aria-hidden />, label: i, where: "", run: () => void ask(i) })) : [];
    const pages = search(q, can).slice(0, 6).map((v) => ({ key: v.href, icon: <ArrowRight size={16} aria-hidden />, label: v.label, where: v.where, run: () => { if (mayLeave()) { close(); router.push(v.href); } } }));
    const things = findDevices(q, devices).map(({ room, device }) => ({ key: room ?? device!.id, icon: <Tv size={16} aria-hidden />, label: room ? "Room " + room : device!.name, where: room ? devices.filter((d) => d.roomNumber === room).map((d) => (d.platform === "chromecast" ? "Chromecast" : "TV")).join(", ") : device!.ip, run: () => show(room ? { kind: "room", id: room } : { kind: "device", id: device!.id }) }));
    return asks(q) ? [...question, ...things, ...pages] : [...things, ...pages, ...question];
  // The functions only close over setters and the router.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, devices, can, may]);

  const cause = (id: string) => found?.cases.find((c) => c.id === id);
  const answer = (r: Reply) => {
    if (r.source !== "rules" && r.source !== "claude") return <p className="ak-text">{WHY[r.source]}</p>;
    const steps = r.source === "claude" ? r.steps.flatMap((s) => { const c = cause(s.case), step = c?.steps[s.step]; return c && step ? [{ c, step }] : []; }) : [];
    return <><p className="ak-text">{r.text}</p>
      {!!steps.length && <ol className="ak-steps">{steps.map(({ c, step }) => <li key={c.id + step.text}><button type="button" className="cx-open" onClick={() => show({ kind: "cause", id: c.id })}>{step.text}</button></li>)}</ol>}
      <div className="cx-buttons">{r.source === "rules" && r.room && <button type="button" className="btn btn-sm" onClick={() => show({ kind: "room", id: r.room! })}>Open room {r.room}</button>}
        {r.cases.map(cause).filter((c) => !!c).slice(0, 4).map((c) => <button key={c.id} type="button" className="btn btn-sm" onClick={() => show({ kind: "cause", id: c.id })}>{c.title}</button>)}</div>
      {r.source === "claude" && <p className="cx-hint">{r.looked.length ? "Looked at: " + r.looked.join(", ") + ". " : ""}{r.missing.length ? "Not known: " + r.missing.join(", ") + ". " : ""}Claude can be wrong. It can’t change anything.</p>}</>;
  };

  return <>
    <button type="button" className="cx-find" aria-haspopup="dialog" onClick={() => setOpen(true)}><Search size={16} aria-hidden /><span>{may ? "Find a room, device or page, or ask a question" : "Find a page or setting"}</span><kbd aria-hidden>⌘K</kbd></button>
    <dialog ref={box} className="ak" aria-label="Find or ask" onClose={close} onClick={(e) => { if (e.target === box.current) close(); }}>
      {open && <div className="ak-box">
        <label className="ak-input"><Search size={18} aria-hidden /><input autoFocus type="text" role="combobox" aria-label="Find a room, device or page, or ask a question" aria-expanded={!!rows.length && !asked} aria-controls="ak-rows" aria-autocomplete="list" aria-activedescendant={!asked && rows[at] ? "ak-" + at : undefined}
          maxLength={300} placeholder={may ? "Room 214, Netflix, or “why is floor 2 not casting?”" : "Find a page or setting"} value={text} onChange={(e) => { setText(e.target.value); setAt(0); setAsked(null); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (rows.length) setAt((n) => (n + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length); }
            else if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); if (!asked) rows[at]?.run(); }
          }} /><kbd aria-hidden>Esc</kbd></label>
        {asked ? <div className="ak-answer" aria-live="polite" aria-busy={!!asked.busy}>
          <h2>{asked.question}</h2>
          {asked.busy === "rules" ? <p className="cx-hint">Checking the hotel…</p> : asked.reply && answer(asked.reply)}
          {asked.more && <section className="ak-more"><h3><Sparkles size={15} aria-hidden /> Claude</h3>{answer(asked.more)}</section>}
          {asked.error && <p className="notice notice-error" role="alert">{asked.error}</p>}
          {asked.reply && !asked.more && found?.assistant && <button type="button" className="btn btn-sm" disabled={!!asked.busy} onClick={() => void ask(asked.question, true)}><Sparkles size={15} aria-hidden /> {asked.busy ? "Claude is looking…" : "Ask Claude to look deeper"}</button>}
        </div> : <ul id="ak-rows" role="listbox" aria-label="Results">
          {rows.map((r, i) => <li key={r.key} id={"ak-" + i} role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={r.run} onMouseEnter={() => setAt(i)}>{r.icon}<strong>{r.label}</strong><span>{r.where}</span></li>)}
          {!rows.length && !!text.trim() && <li role="option" aria-selected={false} aria-disabled><span>Nothing matches.</span></li>}
        </ul>}
      </div>}
    </dialog>
  </>;
}
