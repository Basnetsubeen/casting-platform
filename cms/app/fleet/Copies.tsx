"use client";

import { CheckCircle2, CloudUpload, KeyRound, TriangleAlert } from "lucide-react";
import { usePoll } from "../components/console/bits";
import { bytes } from "../lib/gateway";
import styles from "./copies.module.css";

type Copy = { id: string; taken: string; size: number; key: string; release: string | null };
type Late = { id: string; name: string; last: string | null };
const when = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const often = (days: number) => days === 1 ? "every day" : `every ${days} days`;
const OFF = "The hub keeps no copies outside the hotels yet. Set a bucket and your company’s recovery key on the hub to turn this on.";

/** A hotel's encrypted backups in the company's bucket. */
export function HotelCopies({ id }: { id: string }) {
  const data = usePoll<{ on: boolean; days: number; key: string; copies: Copy[]; ssh: string | null }>(`/api/fleet/hotels/${id}/copies`, 60_000);
  if (data === undefined) return null;
  const last = data?.copies?.[0], late = data?.on && (!last || Date.now() - Date.parse(last.taken) > (data.days + 1) * 86_400_000);
  return <><section className={"fl-panel " + styles.copies} aria-labelledby="copies">
    <h2 id="copies"><CloudUpload size={18} aria-hidden /> Backups outside this hotel</h2>
    {!data ? <p className="fl-note">The copies can’t be read right now. Trying again in a minute.</p> : !data.on ? <p className="fl-note">{OFF}</p> : <>
      <p>{late ? <TriangleAlert size={16} aria-hidden /> : <CheckCircle2 size={16} aria-hidden />} {!last ? "No copy has arrived yet. Run “aurora install” on the gateway." : late ? `The newest copy is from ${when(last.taken)}, and one is due ${often(data.days)}. Run “aurora status” on the gateway.` : `Copied ${often(data.days)}. The newest is from ${when(last.taken)}.`}</p>
      {last && <><div className="fl-scroll"><table>
        <thead><tr><th scope="col">Backup made</th><th scope="col">Size</th><th scope="col">System release</th><th scope="col">Opens with key</th></tr></thead>
        <tbody>{data.copies.map((c) => <tr key={c.id}><td>{when(c.taken)}</td><td>{bytes(c.size)}</td><td>{c.release ?? "—"}</td><td><code>{c.key}</code>{c.key !== data.key && <small>An earlier recovery key</small>}</td></tr>)}</tbody>
      </table></div>
      <p className="fl-note">To put one on a new gateway, choose Replace gateway above. Only your company’s recovery key opens them. The hub doesn’t have it.</p></>}
    </>}
  </section>
  {data?.ssh && <section className={"fl-panel " + styles.copies} aria-labelledby="ssh">
    <h2 id="ssh"><KeyRound size={18} aria-hidden /> SSH for engineers</h2>
    <p className={styles.text}>Sign an engineer’s key for this hotel only. It stops working by itself after eight hours. Run this where your company’s SSH authority is kept:</p>
    <pre tabIndex={0} aria-label="Command to sign a key">{`ssh-keygen -s aurora-ssh -I "engineer name" -n ${id} -V +8h id_ed25519.pub`}</pre>
    <p className={"fl-note " + styles.text}>The gateway writes the name into its log at each sign-in. It works once someone at the hotel has agreed to authority <code>{data.ssh}</code> during “aurora install”.</p>
  </section>}</>;
}

/** Hotels that would lose more than they should if their gateway broke today. */
export function LateCopies({ show }: { show: (id: string) => void }) {
  const data = usePoll<{ on: boolean; days: number; hotels: number; late: Late[] }>("/api/fleet/hotels/portfolio/copies", 300_000);
  if (!data?.on || !data.hotels) return null;
  return <section className={"fl-panel " + styles.copies} aria-labelledby="late-copies">
    <h2 id="late-copies"><CloudUpload size={18} aria-hidden /> Backups outside the hotels</h2>
    <p>{data.late.length ? <TriangleAlert size={16} aria-hidden /> : <CheckCircle2 size={16} aria-hidden />} {data.late.length ? `${data.late.length} of ${data.hotels} hotels have no recent copy. A copy is due ${often(data.days)}.` : data.hotels === 1 ? "The hotel has a recent copy." : `All ${data.hotels} hotels have a recent copy.`}</p>
    {!!data.late.length && <div className="fl-scroll"><table>
      <thead><tr><th scope="col">Hotel</th><th scope="col">Newest copy</th></tr></thead>
      <tbody>{data.late.slice(0, 50).map((h) => <tr key={h.id}><td><button className="fl-name" onClick={() => show(h.id)}>{h.name}</button></td><td>{h.last ? when(h.last) : "None yet"}</td></tr>)}</tbody>
    </table></div>}
  </section>;
}
