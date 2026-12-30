"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "./language";
import styles from "./emergency.module.css";

type Message = { id: string; kind: "emergency" | "drill" | "clear"; texts: { language: string; title: string; body: string }[] };

/** The hotel's emergency message on a room iPad. It stays through network trouble, like the one on the TV. */
export default function Emergency({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<Message | null>(null), [read, setRead] = useState(""), [closed, setClosed] = useState("");
  const latest = useRef({ message, read }), ask = useRef<() => void>(() => {});
  latest.current = { message, read };
  useEffect(() => {
    let on = true, seq = 0;
    const load = async () => {
      const mine = ++seq, { message: up, read: done } = latest.current, q = new URLSearchParams();
      if (up && !document.hidden) { q.set("shown", up.id); if (done === up.id) q.set("read", "1"); }
      try {
        const res = await fetch("/casting-api/api/emergency?" + q, { cache: "no-store", signal: AbortSignal.timeout(6500) });
        if (!res.ok) return;
        const { active } = (await res.json()) as { active: Message | null };
        if (on && mine === seq) setMessage((was) => (was?.id === active?.id ? was : active));
      } catch { /* keep what is on the screen */ }
    };
    ask.current = () => void load();
    void load();
    const timer = setInterval(load, 5000);
    return () => { on = false; clearInterval(timer); };
  }, []);
  const up = message && message.id !== closed ? message : null;
  useEffect(() => { if (up) ask.current(); }, [up?.id, read]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!up) return <>{children}</>;
  return <main className={styles.screen} data-kind={up.kind} role="alert">
    {up.kind === "drill" && <p className={styles.drill}>{t("This is a drill")}</p>}
    {up.texts.map((t) => <section key={t.language}><h1>{t.title}</h1><p>{t.body}</p></section>)}
    <button type="button" disabled={up.kind !== "clear" && read === up.id} onClick={() => (up.kind === "clear" ? setClosed(up.id) : setRead(up.id))}>{up.kind === "clear" ? t("Continue") : read === up.id ? t("The hotel knows you have read this") : t("I have read this")}</button>
  </main>;
}
