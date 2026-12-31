import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { IptvChannel } from "../types/tvHome";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { setUnlock, playbackHeaders } from "../utils/liveUnlock";
import { isBack } from "../utils/mediaUrl";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "Delete", "0", "OK"];
const NAMES: Record<string, string> = { ArrowUp: "-3", ArrowDown: "3", ArrowLeft: "-1", ArrowRight: "1" };

/** Asks for the hotel's PIN before a locked channel opens. The appliance checks it, not the TV. */
export function usePin(open: (channel: IptvChannel, token: string) => void) {
  useEffect(() => () => setUnlock(""), []);
  return usePinPad<IptvChannel>(async (asking, pin, wanted) => {
    const res = await fetchWithTimeout(`${API_BASE}/api/iptv/unlock`, { method: "POST", headers: { "Content-Type": "application/json", ...playbackHeaders() }, body: JSON.stringify({ channelId: asking.id, pin }) }, 10_000);
    const body = await res.json().catch(() => null) as { token?: string; source?: string; backupSource?: string | null; message?: string } | null;
    if (!wanted()) return null;
    if (!res.ok || !body?.token) return body?.message || "That didn’t work. Try again.";
    setUnlock(body.token);
    // The appliance player tunes by channel; only the TV's own player needs the address.
    const native = asking.source !== asking.id;
    return () => open({ ...asking, locked: false, ...(native && { source: body.source!, backupSource: body.backupSource ?? null }) }, body.token!);
  }, (c) => `${c.number} ${c.name}`);
}

/** `check` answers what was wrong, or what to do next. Null when the guest closed the pad meanwhile. */
export function usePinPad<T extends { name?: string; title?: string }>(check: (item: T, pin: string, wanted: () => boolean) => Promise<string | (() => void) | null>, label: (item: T) => string, help = "Reception has the PIN. Press Back to cancel.") {
  const [asking, ask] = useState<T | null>(null);
  const [pin, setPin] = useState(""), [problem, say] = useState(""), [busy, setBusy] = useState(false);
  const pad = useRef<HTMLDivElement>(null), wanted = useRef<T | null>(null);
  wanted.current = asking;
  const buttons = () => Array.from(pad.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
  useEffect(() => {
    if (!asking) return;
    const last = document.activeElement as HTMLElement | null;
    setPin(""); say(""); buttons()[4]?.focus();
    return () => { if (last?.isConnected) last.focus({ preventScroll: true }); };
  }, [asking]);

  const send = async () => {
    if (!asking || busy || pin.length < 4) return;
    setBusy(true);
    try {
      const next = await check(asking, pin, () => wanted.current === asking);
      if (wanted.current !== asking || next === null) return; // closed while it was checking
      if (typeof next === "string") { setPin(""); say(next); buttons()[4]?.focus(); return; }
      ask(null); next();
    } catch { say("The hotel’s TV service didn’t answer. Try again."); } finally { setBusy(false); }
  };
  const press = (k: string) => {
    // Not disabled while checking: a TV would lose its place on the pad.
    if (busy) return;
    if (k === "OK") return void send();
    say("");
    if (k === "Delete") return setPin((p) => p.slice(0, -1));
    setPin((p) => (p + k).slice(0, 6));
  };
  /** Returns whether the key was used. Channel up and down still work, to move past a locked channel. */
  const key = (name: string): boolean => {
    if (!asking || name === "ChannelUp" || name === "ChannelDown") return false;
    const all = buttons(), at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (/^(Digit)?\d$/.test(name)) { press(name.slice(-1)); if (pin.length >= 3) all[11]?.focus(); }
    else if (name === "Backspace" || name === "Delete") press("Delete");
    else if (isBack(name) || name === "Back") ask(null);
    else if (name === "Enter") all[at]?.click();
    else if (NAMES[name]) all[(Math.max(0, at) + Number(NAMES[name]) + 12) % 12]?.focus();
    return true;
  };
  const panel = asking && <div className="air-prompt air-pin" role="dialog" aria-label={t("PIN for {name}", { name: asking.name ?? asking.title ?? "" })}>
    <small>{label(asking)}</small>
    <strong>{t("Enter the PIN")}</strong>
    <output aria-label={t("{n} digits entered", { n: pin.length })}>{Array.from({ length: Math.max(4, pin.length) }, (_, i) => <i key={i} data-on={i < pin.length} />)}</output>
    <div ref={pad}>{KEYS.map((k) => <button key={k} aria-disabled={busy} onClick={() => press(k)}>{k === "Delete" ? t("Delete") : k}</button>)}</div>
    <p role="alert">{t(problem || (busy ? "Checking…" : help))}</p>
  </div>;
  return { asking, ask, key, panel };
}
