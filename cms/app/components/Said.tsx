/** What the last change did. */
export default function Said({ said }: { said: { ok: boolean; text: string } | null }) {
  return said && <p className={"notice " + (said.ok ? "notice-ok" : "notice-error")} role={said.ok ? "status" : "alert"}>{said.text}</p>;
}
