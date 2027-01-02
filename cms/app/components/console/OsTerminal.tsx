"use client";

import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { api } from "../../lib/api";
import { fromBase64 } from "../../lib/save-file";
import { backendUrl } from "../../lib/cms-config";

/** A hotel reached through the hub, and the way to it. */
export type At = { hotel: string; via: string };
/** This tab's shell, so a reload finds it again. It is no use without the sign-in of the account that opened it. */
const keyOf = (at?: At) => "cms.os-shell" + (at ? "." + at.hotel : ""), PAUSE = 80, LOOK = 200, PIECE = 16_000;
export async function endShell(token: string | null, at?: At) {
  const key = keyOf(at), id = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  if (id && token) await api(token, `${at?.via ?? ""}/api/os-shell/${id}`, { method: "DELETE" }).catch(() => {});
}

/** The root shell of the device. It stays connected while it is out of sight, and picks up where it was after a lost connection. `stopped` hears that the hub wants a new code (428) or has ended the visit (410). */
export default function OsTerminal({ token, shown, at: hub, stopped }: { token: string; shown: boolean; at?: At; stopped?: (status: number) => void }) {
  const place = useRef<HTMLDivElement>(null), live = useRef(token), show = useRef<() => void>(() => {}), stop = useRef(stopped);
  useEffect(() => { live.current = token; stop.current = stopped; });
  useEffect(() => {
    const KEY = keyOf(hub), SHELL = (hub?.via ?? "") + "/api/os-shell";
    let here = true, tidy = () => {};
    /** True when the hub has to be asked again first. */
    const halted = (status?: number) => { if (!hub || !stop.current || (status !== 428 && status !== 410)) return false; if (here) stop.current(status); return true; };
    const leave = new AbortController();
    // Later than React's trial run in development, which would open a second shell.
    const start = setTimeout(async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      if (!here || !place.current) return;
      const term = new Terminal({ cursorBlink: true, fontSize: 14, lineHeight: 1.2, scrollback: 20_000, fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace', theme: { background: "#0f1a31", foreground: "#dfe7f7", cursor: "#adcaff", selectionBackground: "#3d5a94", black: "#263a63", brightBlack: "#8fa3cc", blue: "#7aa7ff", brightBlue: "#adcaff" } });
      const fit = new FitAddon(), wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), note = (text: string) => term.write(`\r\n\x1b[33m${text}\x1b[0m\r\n`);
      let id = sessionStorage.getItem(KEY), old = !!id, at = 0, typed = "", sending = false, again: (() => void) | null = null;
      term.loadAddon(fit); term.open(place.current);
      const size = () => { if (id) void api(live.current, `${SHELL}/${id}/size`, { method: "PUT", body: { cols: term.cols, rows: term.rows } }).catch(() => {}); };
      show.current = () => { if (place.current?.offsetParent) { fit.fit(); term.focus(); } };
      const watch = new ResizeObserver(() => { if (place.current?.offsetParent) fit.fit(); });
      watch.observe(place.current); fit.fit(); term.focus();
      term.onResize(size);
      term.attachCustomKeyEventHandler((e) => {
        if (e.ctrlKey && e.code === "Backquote") return false; // Shows and hides this window.
        if (e.type === "keydown" && e.ctrlKey && e.code === "KeyC" && term.hasSelection()) { void navigator.clipboard?.writeText(term.getSelection()); term.clearSelection(); e.preventDefault(); return false; }
        // The browser pastes. Ctrl+V would otherwise type a control code.
        return !(e.ctrlKey && !e.altKey && e.code === "KeyV");
      });
      const send = async () => {
        if (sending || !id) return;
        sending = true;
        while (typed && id) {
          const text = typed.slice(0, PIECE);
          typed = typed.slice(PIECE);
          try { await api(live.current, `${SHELL}/${id}/input`, { method: "POST", body: { text } }); }
          catch (e) { typed = ""; if (halted((e as { status?: number }).status)) return; if (here && id) note((e as Error).message); }
          // Fast typing goes in small groups. A request for each key would look like an attack to the hotel's own protection.
          await wait(PAUSE);
        }
        sending = false;
      };
      term.onData((d) => { if (again) { if (d.includes("\r")) again(); return; } typed += d; void send(); });
      tidy = () => { watch.disconnect(); term.dispose(); };

      const ask = async (text: string, keep = false) => { if (!keep) { id = null; sessionStorage.removeItem(KEY); } note(text + (keep ? " Press Enter to try again." : " Press Enter to start a new one.")); await new Promise<void>((r) => { again = r; }); again = null; term.reset(); at = 0; };
      let lost = 0;
      while (here) {
        try {
          if (!id) {
            id = (await api<{ id: string }>(live.current, SHELL, { method: "POST", body: { cols: term.cols, rows: term.rows } })).id;
            if (!here) return void api(live.current, SHELL + "/" + id, { method: "DELETE" }).catch(() => {});
            sessionStorage.setItem(KEY, id);
          } else if (old) size();
        } catch (e) { if (halted((e as { status?: number }).status)) return; await ask((e as Error).message); continue; }
        const began = Date.now();
        try {
          const res = await fetch(`${backendUrl}${SHELL}/${id}/output?from=${at}`, { headers: { Authorization: "Bearer " + live.current }, signal: leave.signal, cache: "no-store" });
          if (halted(res.status)) return;
          if (!res.ok) {
            const why = ((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? "The shell didn’t answer.";
            // 5xx: the device or its console is starting again. The shell itself may still be there.
            // Left from before a reload, and over since.
            if (res.status === 404 && old) { id = null; old = false; continue; }
            if (res.status < 500) { await ask(why, res.status !== 404); lost = 0; continue; }
            throw Error(why);
          }
          if (lost > 1) note("Connected again.");
          lost = 0; old = false;
          const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
          let rest = "", ended: number | undefined;
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const lines = (rest + value).split("\n");
            rest = lines.pop()!;
            for (const line of lines) {
              const said = JSON.parse(line) as { at: number; data?: string; ended?: number };
              if (said.ended !== undefined) { ended = said.ended; continue; }
              // Waits for the screen, so a flood slows the program down instead of the browser.
              if (said.data) await new Promise<void>((r) => term.write(fromBase64(said.data!), r));
              at = said.at;
            }
          }
          if (ended !== undefined) { await ask("The shell has ended."); continue; }
          // Through the hub each look is a request of its own. This keeps a flood of output under the hub's limit for one address.
          if (hub) { await wait(Math.max(0, began + LOOK - Date.now())); continue; }
        } catch { if (!here) return; }
        if (++lost === 2) note("The connection was lost. What runs in the shell goes on. Trying again…");
        await wait(Math.min(5000, 300 * lost));
      }
    }, 0);
    return () => { here = false; clearTimeout(start); leave.abort(); tidy(); };
  }, []);
  useEffect(() => { if (shown) show.current(); }, [shown]);
  return <div className="cl-os" hidden={!shown}><div ref={place} /></div>;
}
