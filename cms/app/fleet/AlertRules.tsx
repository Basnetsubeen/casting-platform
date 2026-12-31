import { revisionQuery } from "../lib/revision";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Open, Panel, Pick, Table, Text, Tick } from "../components/gateway/kit";
import SaveDrawer from "../components/wifi/SaveDrawer";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { indexTree, type Tree } from "./tree";

type Channel = "email" | "chat" | "teams";
type Rule = { id: string; revision?: string; name: string; enabled: boolean; unitId: string; topics: string[]; urgentOnly: boolean; channel: Channel; target: string; failures: number; error: string | null; sent: number; sentAt: string | null };
type Data = { mailReady: boolean; topics: { id: string; name: string }[]; rules: Rule[] };
const path = "/api/fleet/alert-rules";
const CHANNEL: Record<Channel, string> = { email: "Email", chat: "Slack or Google Chat", teams: "Microsoft Teams" };
const when = (t: string) => new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

/** Who is told about what, for each part of the organisation. */
export function AlertRules({ tree }: { tree: Tree | null | undefined }) {
  const { token } = useCmsAuth();
  const index = useMemo(() => tree && indexTree(tree), [tree]);
  const [data, setData] = useState<Data | null>(), [editing, edit] = useState<Rule | "new" | null>(null), [note, say] = useState<{ text: string; bad?: boolean }>(), [testing, test] = useState("");
  const load = useCallback(() => (token ? api<Data>(token, path).then(setData, () => setData((old) => old ?? null)) : Promise.resolve()), [token]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 30_000); return () => clearInterval(t); }, [load]);
  const place = (id: string) => (id === "all" ? "Every hotel" : index?.path(id).map((u) => u.name).join(" / ") || "A part that was removed");
  const send = async (r: Rule) => {
    test(r.id); say(undefined);
    try {
      const { warning } = await api<{ warning: string | null }>(token!, `${path}/${r.id}/test` + revisionQuery(r), { method: "POST" });
      say(warning ? { text: warning, bad: true } : { text: `Test sent for ${r.name}. Check that it arrived.` });
    } catch (e) { say({ text: `The test for ${r.name} didn’t go out. ${(e as Error).message}`, bad: true }); }
    test("");
  };
  return <><header className="cx-head"><h1>Alert rules</h1><p>Send each team only the alerts for its own hotels. A rule sends one summary of what is new and one when it is fixed, so a large outage is still one message.</p></header>
    {note && <p className={"notice" + (note.bad ? " notice-error" : " notice-ok")} role={note.bad ? "alert" : "status"}>{note.text}</p>}
    <Panel title="Rules" action={<button type="button" className="btn btn-primary btn-sm" disabled={!data || !index} onClick={() => edit("new")}>Add rule</button>}>
      {!data ? <div className="empty">{data === null ? <><p role="alert">Couldn’t load the rules.</p><button type="button" className="btn" onClick={() => void load()}>Try again</button></> : <p>Loading…</p>}</div>
        : <Table head={["Rule", "Hotels", "About", "Sent to", "State", ""]} empty="No rules yet. Add one so a team hears about its own hotels.">{data.rules.map((r) => <tr key={r.id}>
          <td><Open onClick={() => edit(r)}>{r.name}</Open></td><td style={{ whiteSpace: "normal" }}>{place(r.unitId)}</td>
          <td style={{ whiteSpace: "normal" }}>{r.topics.length === data.topics.length ? "Everything" : data.topics.filter((t) => r.topics.includes(t.id)).map((t) => t.name).join(", ")}{r.urgentOnly && ". Urgent only"}</td>
          <td style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>{CHANNEL[r.channel]}<small className="cx-hint" style={{ display: "block" }}>{r.target.split(",").join(", ")}</small></td>
          <td style={{ whiteSpace: "normal" }}><span className={"status " + (!r.enabled ? "status-unknown" : r.error ? "status-offline" : "status-online")}>{!r.enabled ? "Off" : r.failures ? "Not getting through" : r.error ? "Partly delivered" : "On"}</span>
            <small className="cx-hint" style={{ display: "block" }}>{r.error ? r.error + (r.failures ? " Still trying." : "") : r.sentAt ? `${r.sent.toLocaleString()} sent, last ${when(r.sentAt)}` : "Nothing sent yet"}</small></td>
          <td><button type="button" className="btn btn-sm" disabled={testing === r.id} onClick={() => void send(r)}>{testing === r.id ? "Sending…" : "Send a test"}</button></td></tr>)}</Table>}
    </Panel>
    {editing && data && index && <Editor rule={editing === "new" ? null : editing} data={data} places={index.places} close={() => { edit(null); void load(); }} token={token!} />}
  </>;
}

function Editor({ rule, data, places, close, token }: { rule: Rule | null; data: Data; places: (readonly [string, string])[]; close: () => void; token: string }) {
  const [f, set] = useState<Omit<Rule, "id" | "failures" | "error" | "sent" | "sentAt">>(() => rule ? { ...rule, target: rule.channel === "email" ? rule.target.split(",").join(", ") : "" }
    : { name: "", enabled: true, unitId: "all", topics: ["offline", "internet"], urgentOnly: false, channel: data.mailReady ? "email" : "chat", target: "" });
  const put = (patch: Partial<typeof f>) => set((old) => ({ ...old, ...patch })), kept = rule && rule.channel === f.channel && f.channel !== "email";
  const save = () => api(token, rule ? `${path}/${rule.id}` + revisionQuery(rule) : path, { method: rule ? "PUT" : "POST", body: { name: f.name, enabled: f.enabled, unitId: f.unitId, topics: f.topics, urgentOnly: f.urgentOnly, channel: f.channel, ...(f.target.trim() ? { target: f.target } : {}) } });
  return <SaveDrawer title={rule ? rule.name : "Add rule"} onClose={close} save={save} remove={rule ? { ask: `Delete ${rule.name}? Its people stop getting alerts.`, run: () => api(token, `${path}/${rule.id}/delete` + revisionQuery(rule), { method: "POST" }) } : undefined}>
    <div className="cx-stack">
    <Text label="Name" value={f.name} onChange={(name) => put({ name })} required hint="People see this in every message." />
    <Pick label="Hotels" value={f.unitId} options={[["all", "Every hotel"], ...places.map(([id, name]) => [id, name] as [string, string])]} onChange={(unitId) => put({ unitId })} hint="Hotels added there later are included." />
    <fieldset className="cx-plain"><legend className="cx-label">Tell them about</legend>{data.topics.map((t) => <Tick key={t.id} label={t.name} checked={f.topics.includes(t.id)} onChange={(on) => put({ topics: on ? [...f.topics, t.id] : f.topics.filter((x) => x !== t.id) })} />)}</fieldset>
    <Pick label="When" value={f.urgentOnly ? "urgent" : "new"} options={[["new", "As soon as something fails"], ["urgent", "Only when it becomes urgent"]]} onChange={(v) => put({ urgentOnly: v === "urgent" })} hint="Automation decides when an alert becomes urgent." />
    <Pick label="Send by" value={f.channel} options={Object.entries(CHANNEL)} onChange={(v) => put({ channel: v as Channel, target: "" })} hint={f.channel === "email" && !data.mailReady ? "Email isn’t set up on this hub yet." : undefined} />
    {f.channel === "email" ? <Text label="Email addresses" value={f.target} onChange={(target) => put({ target })} required hint="Up to 10, with commas between them." />
      : <Text label="Webhook address" value={f.target} onChange={(target) => put({ target })} required={!kept} placeholder={kept ? `Saved for ${rule.target}` : "https://"} hint={kept ? "Leave empty to keep the saved one." : "Create an incoming webhook in the channel and paste its address. It is stored encrypted."} />}
    <Tick label="Send alerts from this rule" checked={f.enabled} onChange={(enabled) => put({ enabled })} />
    </div>
  </SaveDrawer>;
}
