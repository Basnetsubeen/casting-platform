"use client";

import { Copy, Maximize2, Minimize2, Minus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { complete, learn, run, type Ctx, type Drafts, type Tone } from "../../lib/cli";
import { propertyName, remote } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { useGateway } from "../gateway/GatewayProvider";
import OsTerminal, { endShell } from "./OsTerminal";

export const TOGGLE = "command-line";
type Line = { id: number; text: string; tone?: Tone | "typed" };
const PROMPT = propertyName + ">", KEEP = 1500;

/** The command line, docked under whichever page is open: the device's own root shell for administrators, and the console's settings commands. Both go on while the window is minimised or staff move between pages. */
export default function CommandLine() {
  const { token, can } = useCmsAuth(), gateway = useGateway(), mine = can("network.manage") && !!token, root = can("system.shell") && !remote;
  const [open, setOpen] = useState(false), [small, setSmall] = useState(false), [tab, setTab] = useState<"shell" | "settings">("shell"), [big, setBig] = useState(false), [lines, setLines] = useState<Line[]>([]), [text, setText] = useState(""), [prompt, setPrompt] = useState(PROMPT), [busy, setBusy] = useState(false), [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null), log = useRef<HTMLDivElement>(null), back = useRef<HTMLElement | null>(null);
  // What was typed or pasted waits here, so a pasted script also answers its own questions.
  const queue = useRef<string[]>([]), wake = useRef<((text: string) => void) | null>(null), stop = useRef<(() => void) | null>(null);
  const past = useRef<string[]>([]), at = useRef(0), id = useRef(0), drafts = useRef<Drafts>({}), live = useRef({ gateway, token });
  useEffect(() => { live.current = { gateway, token }; });

  const say = useCallback((text: string, tone?: Line["tone"]) => setLines((old) => [...old, { id: ++id.current, text, tone }].slice(-KEEP)), []);
  const context = useCallback((ended: () => boolean): Ctx => ({
    call: (path, method, body) => api(live.current.token!, path, { method, body }),
    gateway: () => live.current.gateway,
    drafts: drafts.current,
    print: (text, tone) => { if (!ended()) say(text, tone); },
    ask: async (question) => {
      setPrompt(question.trim());
      const answer = queue.current.shift() ?? await new Promise<string>((r) => { wake.current = r; });
      if (!ended()) say(question + answer, "typed");
      return answer.trim();
    },
    sleep: (ms) => new Promise((done, fail) => setTimeout(() => (ended() ? fail(Error("stopped")) : done()), ms)),
    save: (name, base64) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), (v) => v.charCodeAt(0))], { type: "application/vnd.tcpdump.pcap" }));
      a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    },
    clear: () => setLines([]),
  }), [say]);

  useEffect(() => {
    if (!mine) return;
    let here = true;
    void (async () => {
      while (here) {
        setPrompt(PROMPT);
        const typed = queue.current.shift() ?? await new Promise<string>((r) => { wake.current = r; });
        if (!here) return;
        say(PROMPT + " " + typed, "typed");
        let ended = false;
        setBusy(true);
        try { await Promise.race([run(typed, context(() => ended)), new Promise<never>((_, fail) => { stop.current = () => { ended = true; queue.current = []; fail(Error("Stopped. Anything already sent to the device still happens.")); }; })]); }
        catch (e) {
          say((e as Error).message, ended ? "dim" : "bad");
          // The rest of a script counts on the line that failed. It must never reach "apply" without it.
          if (queue.current.length) say(`${queue.current.length} more ${queue.current.length === 1 ? "line was" : "lines were"} not run.`, "bad");
          queue.current = [];
        }
        stop.current = null;
        setBusy(false);
        // The next line of a script has to see what this one changed.
        await new Promise((r) => setTimeout(r, 30));
      }
    })();
    return () => { here = false; stop.current?.(); };
  }, [mine, context, say]);

  const inShell = root && tab === "shell";
  const minimise = useCallback(() => { setSmall(true); back.current?.focus(); }, []);
  const close = useCallback(() => { stop.current?.(); endShell(live.current.token); setOpen(false); setSmall(false); back.current?.focus(); }, []);
  useEffect(() => {
    if (!mine) return;
    const toggle = () => { if (open && !small) minimise(); else { back.current = document.activeElement as HTMLElement | null; setOpen(true); setSmall(false); } };
    const key = (e: KeyboardEvent) => { if (e.ctrlKey && e.code === "Backquote") { e.preventDefault(); toggle(); } };
    window.addEventListener(TOGGLE, toggle); window.addEventListener("keydown", key);
    return () => { window.removeEventListener(TOGGLE, toggle); window.removeEventListener("keydown", key); };
  }, [mine, open, small, minimise]);
  useEffect(() => { if (open && !small && !inShell) input.current?.focus(); }, [open, small, inShell]);
  useEffect(() => { if (open) void learn(context(() => true)); }, [open, context]);
  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight); }, [lines, open, big, small, inShell]);

  if (!mine || !open) return null;
  const send = (typed: string) => { const next = wake.current; if (next) { wake.current = null; next(typed); } else queue.current.push(typed); };
  const enter = () => { if (text.trim() && past.current[past.current.length - 1] !== text) past.current.push(text); at.current = past.current.length; setText(""); send(text); };
  const recall = (by: number) => { at.current = Math.max(0, Math.min(past.current.length, at.current + by)); setText(past.current[at.current] ?? ""); };
  const key = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const { selectionStart: from, selectionEnd: to } = e.currentTarget;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); recall(e.key === "ArrowUp" ? -1 : 1); }
    else if (e.ctrlKey && e.key === "c" && from === to && !getSelection()?.toString()) { e.preventDefault(); if (stop.current) stop.current(); else { say(PROMPT + " " + text + "^C", "typed"); setText(""); } }
    else if (e.ctrlKey && e.key === "l") { e.preventDefault(); setLines([]); }
    else if (e.key === "Escape") { e.stopPropagation(); if (text) setText(""); else minimise(); }
    // With nothing typed, Tab moves on to the buttons as usual.
    else if (e.key === "Tab" && !e.shiftKey && text.trim()) {
      e.preventDefault();
      const { start, options } = complete(text, context(() => true));
      if (options.length === 1) return setText(start + options[0] + " ");
      if (!options.length) return;
      let shared = options[0];
      while (!options.every((o) => o.toLowerCase().startsWith(shared.toLowerCase()))) shared = shared.slice(0, -1);
      if (start.length + shared.length > text.length) setText(start + shared); else say(options.join("   "), "dim");
    }
  };
  return <section className="cl" data-big={big || undefined} hidden={small} aria-label="Command line">
    <header>{root ? <div className="cl-tabs" role="group" aria-label="What to type in">
      <button type="button" aria-pressed={inShell} onClick={() => setTab("shell")}>System shell</button>
      <button type="button" aria-pressed={!inShell} onClick={() => setTab("settings")}>Settings commands</button></div> : <strong>Command line</strong>}
      <span>{inShell ? "Full control of this device, as root" : busy ? "Working. Ctrl+C stops" : "Type help to begin"}</span>
      {!inShell && <button type="button" onClick={() => { void navigator.clipboard.writeText(lines.map((l) => l.text).join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {}); }}><Copy size={15} aria-hidden />{copied ? "Copied" : "Copy all"}</button>}
      <button type="button" aria-label="Minimise" title="Minimise (Ctrl+`). Everything goes on" onClick={minimise}><Minus size={18} aria-hidden /></button>
      <button type="button" aria-label={big ? "Usual size" : "Full size"} title={big ? "Usual size" : "Full size"} onClick={() => setBig(!big)}>{big ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}</button>
      <button type="button" aria-label="Close" title={root ? "Close and end the shell" : "Close"} onClick={close}><X size={18} aria-hidden /></button></header>
    {root && <OsTerminal token={token!} shown={inShell && !small} />}
    <div className="cl-log" ref={log} hidden={inShell} tabIndex={0} aria-label="What was typed and answered" onClick={() => { if (!getSelection()?.toString()) input.current?.focus(); }}>
      <div role="log">{lines.map((l) => <pre key={l.id} data-tone={l.tone}>{l.text}</pre>)}</div>
      <form onSubmit={(e) => { e.preventDefault(); enter(); }}><label htmlFor="cl-input">{prompt}</label>
        <input id="cl-input" ref={input} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={key} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onPaste={(e) => { const pasted = e.clipboardData.getData("text").split(/\r?\n/); if (pasted.length < 2) return; e.preventDefault(); const all = [text + pasted[0], ...pasted.slice(1)]; setText(all.pop()!); all.forEach(send); }} /></form></div>
  </section>;
}
