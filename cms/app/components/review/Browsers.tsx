"use client";

import { useAct } from "../../hooks/useAct";
import Said from "../Said";
import { usePoll } from "../console/bits";
import { Panel, Table } from "../gateway/kit";
import { time } from "../security/useSecurity";

type Browser = { id: string; username: string; label: string; address: string | null; firstAt: string; lastAt: string; allowed: boolean };

/** Review, Known browsers: where each account has been signed in from. */
export default function Browsers() {
  const { act, busy, version, said } = useAct(), data = usePoll<{ on: boolean; browsers: Browser[] }>("/api/auth/browsers?v=" + version, 60_000);
  return <><Said said={said} /><Panel title={data?.on ? "New browsers wait for approval" : "Remembered browsers"} note={data ? data.on ? "A browser that isn’t here waits for a second administrator." : "Remembered for when you hold sign-ins from new browsers. Nothing is held now." : undefined}>
    <Table head={["Account", "Browser", "Last address", "First used", "Last used", ""]} empty={data === undefined ? "Loading…" : data === null ? "This can’t be read right now." : "None yet. They are remembered from the next sign-in."}>
      {(data?.browsers ?? []).map((b) => <tr key={b.id} style={{ cursor: "default" }}><td>{b.username}</td><td>{b.label}{!b.allowed && <small className="cx-hint">Refused</small>}</td><td className="mono">{b.address ?? "Not known"}</td><td>{time(Date.parse(b.firstAt))}</td><td>{time(Date.parse(b.lastAt))}</td>
        <td><button type="button" className="btn btn-sm" disabled={busy} aria-label={`Forget ${b.label} of ${b.username}`} onClick={() => confirm(`Forget this browser? ${b.username} is treated as new there next time. A session that is open now lasts up to 12 hours; to end it now, change the password.`) && void act("DELETE", "/api/auth/browsers/" + b.id, undefined, "Forgotten.")}>Forget</button></td></tr>)}
    </Table>
  </Panel></>;
}
