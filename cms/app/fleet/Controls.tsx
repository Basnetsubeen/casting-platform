import { useEffect, useRef, useState, type ReactNode } from "react";
import { Route, Cast, History, Radio, Tablet, MonitorPlay, Plus, X } from "lucide-react";
import type { Client } from "./Dashboard";

type Settings = { tv: boolean; radio: boolean; cast: boolean; version: number };
type Channel = {
  id: string;
  version: number;
  number: number;
  kind: "TV" | "RADIO";
  name: string;
  source: string;
  backupSource: string | null;
  guideId: string | null;
  isActive: boolean;
};
import { Routing, type RoutingState } from "./Routing";
export type Configuration = { routing?:RoutingState; wifi?: import("./Wireless").Snapshot; publishing?: { number: string }[]; policy: Settings; channels: Channel[] };
export type Task = {
  id: string;
  actor: string;
  kind: string;
  target: string;
  created: string;
  finished: string | null;
  state: string;
  outcome: string | null;
};
type Device = { id?: string; room: string | null; platform?: string };
type Props = {
  id: string;
  name: string;
  enabled: boolean;
  managerDown: boolean;
  config?: Configuration;
  call: Client;
  refresh: () => void;
  children: (actions: (d: Device) => ReactNode) => ReactNode;
};
const verbs: Record<string, string> = {
  routing:"NAT and routing",
  alignment: "Reviewed iPad defaults",
  repair: "Automatic recovery",
  publish: "Publication",
  rollback: "Rollback",
  diagnose: "Diagnostics",
  restart: "Restart",
  policy: "iPad settings",
  create: "Add channel",
  edit: "Edit channel",
  remove: "Remove channel",
};
const stamp = (s: string) => new Date(s).toLocaleString();
function Confirm({
  title,
  body,
  cancel,
  submit,
}: {
  title: string;
  body: string;
  cancel: () => void;
  submit: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog className="fl-dialog" ref={dialog} onCancel={cancel}>
      <h2>{title}</h2>
      <p>{body}</p>
      <div className="fl-actions">
        <button className="fl-btn" autoFocus onClick={cancel}>
          Cancel
        </button>
        <button className="fl-btn fl-primary" onClick={submit}>
          Confirm {title.toLowerCase()}
        </button>
      </div>
    </dialog>
  );
}
export function Controls({ id, name, enabled, managerDown, config, call, refresh, children }: Props) {
  const [panel, open] = useState(""),
    [tasks, log] = useState<Task[]>([]),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  const [pending, setPending] = useState<{ title: string; body: string; payload: object }>(),
    [editing, edit] = useState<Channel | null>(),
    [query, find] = useState("");
  const [revision, update] = useState(0),
    [tracking, track] = useState("");
  const path = "/" + id + "/actions";
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const data = (await call(path, undefined, AbortSignal.timeout(10000))) as Task[];
        if (stopped) return;
        log(data);
        const current = data.find((t) => t.id === tracking);
        if (tracking && (!current || !["claimed", "queued"].includes(current.state))) {
          if (!current) fail("Action is outside the recent history. Review the audit log before retrying.");
          track("");
          refreshRef.current();
        }
        timer = setTimeout(
          load,
          data.some((t) => ["claimed", "queued"].includes(t.state)) || tracking ? 2500 : 30000,
        );
      } catch {
        if (!stopped) {
          fail("Could not load action history. Refresh to check results.");
          timer = setTimeout(load, 12000);
        }
      }
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path, call, revision, tracking]);
  const latest = tasks[0];
  const blocked = busy || !!tracking || (!!latest && ["queued", "claimed"].includes(latest.state));
  const active = !!config && enabled && !blocked;
  async function send(payload: object) {
    if (!active) {
      setPending(undefined);
      return;
    }
    lock(true);
    fail("");
    setPending(undefined);
    try {
      const id = crypto.randomUUID();
      await call(path, { id, payload }, AbortSignal.timeout(14000));
      track(id);
      edit(undefined);
      window.scrollTo(0, 0);
    } catch (e) {
      fail((e as Error).message + " Check action history before trying again.");
    } finally {
      lock(false);
      update((v) => v + 1);
    }
  }
  const actions = (d: Device) => {
    if (!d.id) return <small>Room controller</small>;
    const payload = { device: d.id, room: d.room };
    return (
      <div className="fl-actions">
        <button
          className="fl-btn"
          disabled={!active || managerDown}
          onClick={() => send({ ...payload, kind: "diagnose" })}
        >
          Diagnose
        </button>
        {["android-tv", "chromecast"].includes(d.platform || "") ? (
          <button
            disabled={!active || managerDown}
            className="fl-btn"
            onClick={() =>
              setPending({
                title: "Restart",
                body:
                  name +
                  ", " +
                  (d.room ? "Room " + d.room : "Unassigned") +
                  ", " +
                  d.id +
                  ". This interrupts viewing and active casting.",
                payload: { ...payload, kind: "restart", confirmed: true },
              })
            }
          >
            Restart
          </button>
        ) : (
          <small>No restart adapter</small>
        )}
      </div>
    );
  };
  const channels =
    config?.channels.filter((c) =>
      [c.number, c.name, c.kind, c.source].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
    ) ?? [];
  return (
    <>
      <section className="fl-panel fl-control">
        <div className="fl-actions">
          {["IPTV & radio", "iPad features", "Action history", "NAT & routing"].map((label, i) => {
            const Icon = [MonitorPlay, Tablet, History, Route][i];
            return (
              <button
                className="fl-btn"
                key={label}
                disabled={!config && i !== 2}
                aria-expanded={panel === label}
                onClick={() => open(panel === label ? "" : label)}
              >
                <Icon size={16} />
                {label}
              </button>
            );
          })}
        </div>
        {panel==="NAT & routing" && <Routing key={id} state={config?.routing} active={active} refresh={refresh}
          submit={(title,body,payload)=>setPending({title,body:name+" · "+body,payload})}/>}
        {!config && (
          <p className="fl-note">
            Remote controls are off. Enable fleet remote management on this hotel’s appliance to sync its lineup
            and manage devices.
          </p>
        )}
        {error && (
          <p role="alert" className="fl-warning">
            {error}{" "}
            <button
              className="fl-link"
              onClick={() => {
                fail("");
                update((v) => v + 1);
                refresh();
              }}
            >
              Refresh
            </button>
          </p>
        )}
        <div role="status" className="fl-result">
          {busy || (tracking && latest?.id !== tracking)
            ? "Submitting action…"
            : latest && (
                <>
                  <b>
                    {verbs[latest.kind]}, {latest.state}
                  </b>{" "}
                  {latest.target}, {latest.outcome || "Waiting for the hotel"}{" "}
                  <small>{stamp(latest.created)}</small>
                </>
              )}
        </div>
        {panel === "Action history" && (
          <div className="fl-scroll">
            <p>Latest 50 actions at this hotel</p>
            <table>
              <thead>
                <tr>
                  <th>Requested</th>
                  <th>Operator</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <tr key={t.id}>
                    <td>{stamp(t.created)}</td>
                    <td>{t.actor}</td>
                    <td>{verbs[t.kind]}</td>
                    <td>{t.target}</td>
                    <td>
                      {t.state}
                      <small>
                        {t.outcome} {t.finished && stamp(t.finished)}
                      </small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!tasks.length && <p>No actions recorded.</p>}
          </div>
        )}
        {panel === "iPad features" && config && (
          <form
            key={config.policy.version}
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              setPending({
                title: "Update iPads",
                body: "Apply these changes to every enrolled iPad at " + name + " on its next refresh?",
                payload: {
                  kind: "policy",
                  settings: {
                    version: config.policy.version,
                    tv: data.has("tv"),
                    radio: data.has("radio"),
                    cast: data.has("cast"),
                  },
                },
              });
            }}
          >
            <h3>Watch on room iPads</h3>
            <p className="fl-note">
              Change the Watch page for this hotel. TVs need a channel map or tuning by number. The casting
              shortcut opens the room pairing guide.
            </p>
            <div className="fl-actions">
              {(["tv", "radio", "cast"] as const).map((key, i) => {
                const Icon = [MonitorPlay, Radio, Cast][i];
                return (
                  <label key={key} className="fl-option">
                    <input name={key} type="checkbox" defaultChecked={config.policy[key]} />
                    <Icon size={18} />
                    {["Live TV", "Radio", "Cast & AirPlay"][i]}
                  </label>
                );
              })}
              <button className="fl-btn fl-primary" disabled={!active}>
                Apply to hotel iPads
              </button>
            </div>
          </form>
        )}
        {panel === "IPTV & radio" && config && (
          <>
            <h3>Headend lineup</h3>
            <p className="fl-note">
              Use the UDP or RTP multicast output from your hotel headend. The guide ID links a TV or radio service
              to its XMLTV schedule.
            </p>
            <div className="fl-actions">
              <input
                type="search"
                className="fl-btn"
                placeholder="Search name, number or source"
                value={query}
                onChange={(e) => find(e.target.value)}
              />
              <button className="fl-btn fl-primary" disabled={!active} onClick={() => edit(null)}>
                <Plus size={16} />
                Add channel
              </button>
            </div>
            {editing !== undefined && (
              <form
                className="fl-editor"
                key={editing?.id || "new"}
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const text = (k: string) => String(f.get(k) || "").trim();
                  const channel = {
                    number: Number(text("number")),
                    name: text("name"),
                    kind: text("kind"),
                    guideId: text("guideId") || null,
                    source: text("source"),
                    backupSource: text("backup") || null,
                    isActive: f.has("visible"),
                  };
                  void send(
                    editing
                      ? { kind: "edit", channel, id: editing.id, version: editing.version }
                      : { kind: "create", channel },
                  );
                }}
              >
                <label>
                  Channel number
                  <input required type="number" name="number" min={1} max={9999} defaultValue={editing?.number} />
                </label>
                <label>
                  Name
                  <input required name="name" maxLength={80} defaultValue={editing?.name} />
                </label>
                <label>
                  Type
                  <select name="kind" defaultValue={editing?.kind}>
                    <option value="TV">TV</option>
                    <option value="RADIO">Radio</option>
                  </select>
                </label>
                <label>
                  Guide ID
                  <input name="guideId" maxLength={128} defaultValue={editing?.guideId || ""} />
                </label>
                <label>
                  Multicast address
                  <input
                    required
                    name="source"
                    placeholder="udp://239.10.1.1:5000"
                    defaultValue={editing?.source}
                  />
                </label>
                <label>
                  Backup address
                  <input
                    name="backup"
                    placeholder="rtp://239.10.2.1:5000"
                    defaultValue={editing?.backupSource || ""}
                  />
                </label>
                <label className="fl-option">
                  <input type="checkbox" name="visible" defaultChecked={editing?.isActive} />
                  Publish to guest lineup
                </label>
                <div className="fl-actions">
                  <button disabled={!active} className="fl-btn fl-primary">
                    Save channel
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel edit"
                    className="fl-btn"
                    onClick={() => edit(undefined)}
                  >
                    <X size={16} />
                  </button>
                </div>
              </form>
            )}
            <div className="fl-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Channel</th>
                    <th>Type</th>
                    <th>Primary / backup</th>
                    <th>Visibility</th>
                    <th>Manage</th>
                  </tr>
                </thead>
                <tbody>
                  {channels.map((c) => (
                    <tr key={c.id}>
                      <td>
                        {c.number}, {c.name}
                        <small>{c.guideId}</small>
                      </td>
                      <td>{c.kind}</td>
                      <td>
                        {c.source}
                        <small>{c.backupSource}</small>
                      </td>
                      <td>{c.isActive ? "Published" : "Hidden"}</td>
                      <td>
                        <button className="fl-btn" disabled={!active} onClick={() => edit(c)}>
                          Edit
                        </button>{" "}
                        <button
                          className="fl-btn"
                          disabled={!active}
                          onClick={() =>
                            setPending({
                              title: "Remove channel",
                              body: "Remove " + c.name + " from " + name + "?",
                              payload: { kind: "remove", id: c.id, version: c.version, confirmed: true },
                            })
                          }
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!channels.length && <p>No matching channels.</p>}
            </div>
          </>
        )}
      </section>
      {pending && (
        <Confirm {...pending} cancel={() => setPending(undefined)} submit={() => send(pending.payload)} />
      )}
      {children(actions)}
    </>
  );
}
