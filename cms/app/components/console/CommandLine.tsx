"use client";

import { Copy } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { complete, learn, run, type Ctx, type Drafts, type Tone } from "../../lib/cli";
import { propertyName, remote } from "../../lib/cms-config";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import { useGateway } from "../gateway/GatewayProvider";
import { fromBase64, saveFile } from "../../lib/save-file";
import { Dock, useDock } from "./Dock";
import OsTerminal, { endShell } from "./OsTerminal";
import ShellCode from "./ShellCode";

/** Through the hub: whose shell this is. The way there is already in every address. */
const at = remote ? { hotel: remote.hotelId, via: "" } : undefined;

type Line = { id: number; text: string; tone?: Tone | "typed" };
const PROMPT = propertyName + ">", KEEP = 1500;

/** The command line, docked under whichever page is open: the device's own root shell for administrators, and the console's settings commands. Both go on while the window is minimised or staff move between pages. */
export default function CommandLine() {
  const { token, can } = useCmsAuth(), gateway = useGateway(), mine = can("network.manage") && !!token, root = can("system.shell"), dock = useDock(mine), { open, small, big, minimise } = dock;
  const [locked, lock] = useState(false), [tab, setTab] = useState<"shell" | "settings">("shell"), [lines, setLines] = useState<Line[]>([]), [text, setText] = useState(""), [prompt, setPrompt] = useState(PROMPT), [busy, setBusy] = useState(false), [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null), log = useRef<HTMLDivElement>(null);
  // What was typed or pasted waits here, so a pasted script also answers its own questions.
  const queue = useRef<string[]>([]), wake = useRef<((text: string) => void) | null>(null), stop = useRef<(() => void) | null>(null);
  const past = useRef<string[]>([]), line = useRef(0), id = useRef(0), drafts = useRef<Drafts>({}), live = useRef({ gateway, token });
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
    save: (name, base64) => saveFile(name, fromBase64(base64), "application/vnd.tcpdump.pcap"),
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
  const close = () => { stop.current?.(); void endShell(live.current.token, at); dock.close(); };
  useEffect(() => { if (open && !small && !inShell) input.current?.focus(); }, [open, small, inShell]);
  useEffect(() => { if (open) void learn(context(() => true)); }, [open, context]);
  useEffect(() => { log.current?.scrollTo(0, log.current.scrollHeight); }, [lines, open, big, small, inShell]);

  if (!mine || !open) return null;
  const send = (typed: string) => { const next = wake.current; if (next) { wake.current = null; next(typed); } else queue.current.push(typed); };
  const enter = () => { if (text.trim() && past.current[past.current.length - 1] !== text) past.current.push(text); line.current = past.current.length; setText(""); send(text); };
  const recall = (by: number) => { line.current = Math.max(0, Math.min(past.current.length, line.current + by)); setText(past.current[line.current] ?? ""); };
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
  return <Dock dock={dock} closes={root ? "Close and end the shell" : "Close"} onClose={close} head={<>{root ? <div className="cl-tabs" role="group" aria-label="What to type in">
      <button type="button" aria-pressed={inShell} onClick={() => setTab("shell")}>System shell</button>
      <button type="button" aria-pressed={!inShell} onClick={() => setTab("settings")}>Settings commands</button></div> : <strong>Command line</strong>}
      <span>{inShell ? "Full control of this device, as root" : busy ? "Working. Ctrl+C stops" : "Type help to begin"}</span>
      {!inShell && <button type="button" onClick={() => { void navigator.clipboard.writeText(lines.map((l) => l.text).join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {}); }}><Copy size={15} aria-hidden />{copied ? "Copied" : "Copy all"}</button>}</>}>
    {root && (locked && remote ? inShell && <ShellCode token={token!} hotel={{ id: remote.hotelId, name: remote.hotel }} session={remote.id} done={() => lock(false)} />
      : <OsTerminal token={token!} shown={inShell && !small} at={at} stopped={(status) => { if (status === 428) lock(true); else window.dispatchEvent(new Event("remote-ended")); }} />)}
    <div className="cl-log" ref={log} hidden={inShell} tabIndex={0} aria-label="What was typed and answered" onClick={() => { if (!getSelection()?.toString()) input.current?.focus(); }}>
      <div role="log">{lines.map((l) => <pre key={l.id} data-tone={l.tone}>{l.text}</pre>)}</div>
      <form onSubmit={(e) => { e.preventDefault(); enter(); }}><label htmlFor="cl-input">{prompt}</label>
        <input id="cl-input" ref={input} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={key} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onPaste={(e) => { const pasted = e.clipboardData.getData("text").split(/\r?\n/); if (pasted.length < 2) return; e.preventDefault(); const all = [text + pasted[0], ...pasted.slice(1)]; setText(all.pop()!); all.forEach(send); }} /></form></div>
  </Dock>;
}
