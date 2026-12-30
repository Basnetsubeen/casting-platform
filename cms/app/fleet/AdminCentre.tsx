import {ImageSecurity} from "./ImageSecurity";
import {MediaInsights} from "./MediaInsights";
import {Equipment} from "./Equipment";
import {SecondAdmin} from "./SecondAdmin";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronRight, Database, Layers3, RefreshCw, ShieldCheck, X } from "lucide-react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { indexTree, type Tree } from "./tree";
import s from "./adminCentre.module.css";

type Features = { tv: boolean; radio: boolean; cast: boolean };
type Settings = Features & { enabled: boolean; maxOverdue: number };
type Baseline = Settings & { scope: string; revision: number; updatedAt: string; updatedBy: string };
type Site = {
  id: string;
  name: string;
  region: string;
  received: string | null;
  access: number;
  simulated: boolean;
  held: boolean;
  findings: string[];
  compliance: string;
  scope?: string;
  actual: (Features & { version: number }) | null;
  correctable: boolean;
  overdue: number;
  tablets: number;
  faults: number;
};
type Review = {
  id: string;
  kind: string;
  target: string;
  reason: string;
  requester: string;
  mine: boolean;
  reviewer?: string;
  note?: string;
  state: string;
  expires: string;
  created: string;
  task?: { state: string; outcome: string | null };
  plan: {change:{family?:string}; before: Settings | null; after: Settings | null };
};
type Result = {
  at: number;
  score: number | null;
  cache: string;
  reviewers: number;
  live: number;
  enrolled: number;
  controls: { id: string; label: string; pass: number; total: number; weight: number; link: string }[];
  counts: Record<string, number>;
  size: number;
  total: number;
  rows: Site[];
  rules: Baseline[];
  reviews: Review[];
  pending: number;
};
type Prompt = { title: string; detail: string; submit: string; action: object; id?: string };
const path = "/api/fleet/admin-centre";
const date = (v: string | null) =>
  v ? new Date(v).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "No report";
const labels: Record<string, string> = {
  all: "All hotels",
  aligned: "Compliant",
  drift: "Out of policy",
  unknown: "Unverified",
  unassigned: "No policy",
  attention: "Needs attention",
  held: "Support suspended",
  simulated: "Simulated",
};
const services = { tv: "Live TV", radio: "Radio", cast: "Casting" };
const featureKeys = Object.keys(services) as (keyof Features)[];
const features = (v: Features) =>
  featureKeys
    .filter((k) => v[k])
    .map((k) => services[k])
    .join(", ") || "All media off";
const describe = (v: (Settings&{text?:string}) | null) => v?.text??(
  !v
    ? "No policy"
    : v.enabled === false
      ? "Retired"
      : features(v) + (v.maxOverdue != null ? " · up to " + v.maxOverdue + "% overdue" : ""));
const names: Record<string, string> = {
  patch:"Container patch",remedy:"Equipment action",equipment:"Equipment policy",baseline: "Device policy",
  hold: "Suspend remote support",
  align: "Correct iPad defaults",
};
const holdText =
  "This blocks remote support, cancels queued commands and revokes active engineer VPN grants. A fresh clean security report is required to release the hold.";
const defaultRule: Settings = { enabled: true, tv: true, radio: true, cast: true, maxOverdue: 5 };

function Confirmation({
  prompt,
  close,
  send,
}: {
  prompt: Prompt;
  close: () => void;
  send: (reason: string) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, set] = useState(""),
    [busy, lock] = useState(false),
    [error, fail] = useState("");
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={s.dialog}
      aria-labelledby="review-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          lock(true);
          try {
            await send(reason.trim());
          } catch (err) {
            fail((err as Error).message);
            lock(false);
          }
        }}
      >
        <div className={s.line}>
          <h2 id="review-title">{prompt.title}</h2>
          <button type="button" disabled={busy} onClick={close} aria-label="Close">
            <X size={17} />
          </button>
        </div>
        <p>{prompt.detail}</p>
        <label>
          {prompt.id ? "Decision note" : "Reason for change"}
          <input
            required
            autoComplete="off"
            minLength={6}
            maxLength={240}
            value={reason}
            onChange={(e) => set(e.target.value)}
            placeholder="Include a ticket or maintenance reference"
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className={s.line}>
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className={s.primary} disabled={busy || reason.trim().length < 6}>
            {busy ? "Saving…" : prompt.submit}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function Editor({ scope, rule, ask }: { scope: string; rule?: Baseline; ask: (p: Prompt) => void }) {
  const [settings, set] = useState<Settings>(
    rule
      ? { enabled: rule.enabled, tv: rule.tv, radio: rule.radio, cast: rule.cast, maxOverdue: rule.maxOverdue }
      : defaultRule,
  );
  const changed = !rule || Object.entries(settings).some(([k, v]) => rule[k as keyof Settings] !== v);
  return (
    <>
      <div className={s.switches}>
        {featureKeys.map((k) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={settings[k]}
              disabled={!settings.enabled}
              onChange={() => set({ ...settings, [k]: !settings[k] })}
            />
            {services[k]}
          </label>
        ))}
      </div>
      <label>
        Maximum overdue iPads (%)
        <input
          type="number"
          min={0}
          max={100}
          step={1}
          disabled={!settings.enabled}
          value={Number.isNaN(settings.maxOverdue) ? "" : settings.maxOverdue}
          onChange={(e) => set({ ...settings, maxOverdue: e.currentTarget.valueAsNumber })}
        />
      </label>
      {rule && (
        <label className={s.enabled}>
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={() => set({ ...settings, enabled: !settings.enabled })}
          />
          Policy enabled
        </label>
      )}
      <p>
        {rule
          ? "Revision " + rule.revision + " · " + rule.updatedBy + " · " + date(rule.updatedAt)
          : "New policy · choose your defaults"}
      </p>
      <button
        className={s.primary}
        disabled={
          !changed ||
          !Number.isInteger(settings.maxOverdue) ||
          settings.maxOverdue < 0 ||
          settings.maxOverdue > 100
        }
        onClick={() =>
          ask({
            title: "Review device policy",
            detail:
              describe(rule ?? null) +
              " → " +
              describe(settings) +
              ". Approval updates the compliance check. Hotel changes require a separate review.",
            action: { kind: "baseline", scope, revision: rule?.revision ?? 0, settings },
            submit: "Request approval",
          })
        }
      >
        Review policy <ChevronRight size={16} />
      </button>
    </>
  );
}

export function AdminCentre({
  tree,
  showHotel,
}: {
  tree: Tree | null | undefined;
  showHotel: (id: string) => void;
}) {
  const { token } = useCmsAuth();
  const [tab, open] = useState("Overview"),
    [data, save] = useState<Result>(),
    [error, fail] = useState(""),
    [message, say] = useState("");
  const [state, filter] = useState("all"),
    [q, search] = useState(""),
    [page, go] = useState(1),
    [scope, choose] = useState("all");
  const [revision, reload] = useState(0),
    [loading, busy] = useState(false),
    [prompt, ask] = useState<Prompt>();
  const places: (readonly [string, string])[] = [
    ["all", "All enrolled hotels"],
    ...(tree ? indexTree(tree).places : []),
  ];
  const place = (id: string) => places.find(([k]) => id === k)?.[1] ?? id;
  useEffect(() => {
    if (!token) return;
    let live = true,
      timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const load = async () => {
      busy(true);
      try {
        const result = await api<Result>(
          token,
          path + "?" + new URLSearchParams({ state, q, page: String(page) }),
          { signal: controller.signal },
        );
        if (live) {
          save(result);
          fail("");
        }
      } catch (e) {
        if (live) {
          save(undefined);
          fail((e as Error).message);
        }
      } finally {
        if (live) {
          busy(false);
          timer = setTimeout(load, 60000);
        }
      }
    };
    timer = setTimeout(load, 200);
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [token, state, q, page, revision]);
  const send = async (reason: string) => {
    if (!prompt || !token) return;
    const result = await api<{ state: string; taskId?: string }>(
      token,
      path + "/reviews" + (prompt.id ? "/" + prompt.id : ""),
      { method: "POST", body: prompt.id ? { ...prompt.action, note: reason } : { change: prompt.action, reason } },
    );
    say(
      result.taskId
        ? "Approved and queued. Wait for the hotel to confirm the result."
        : result.state === "pending"
          ? "Submitted for independent review."
          : "Request " + result.state + ".",
    );
    ask(undefined);
    open("Approvals");
    reload((n) => n + 1);
  };
  const inspect = (key: string) => {
    search("");
    filter(key);
    go(1);
    open("Compliance");
  };
  const rule = data?.rules.find((r) => r.scope === scope);
  const cards = ["aligned", "drift", "unknown", "unassigned"];
  return (
    <div className={s.hub}>
      <header className={s.head}>
        <div>
          <span className={s.kicker}>Fleet administration</span>
          <h1>Admin centre</h1>
        </div>
        <div className={s.line}>
          {data && (
            <small title="Redis inventory cache">
              <Database size={14} />
              Redis {data.cache} · {new Date(data.at).toLocaleTimeString()}
            </small>
          )}
          <button aria-label="Refresh admin centre" disabled={loading} onClick={() => reload((n) => n + 1)}>
            <RefreshCw size={16} />
            Refresh
          </button>
        </div>
      </header>
      <nav className={s.tabs} aria-label="Admin centre">
        {["Overview", "Compliance", "Device policies","Equipment","Container security","Media insights","Administrators", "Approvals"].map((t) => (
          <button
            key={t}
            aria-pressed={t === tab}
            onClick={() => {
              say("");
              open(t);
            }}
          >
            {t}
            {t === "Approvals" && !!data?.pending && <b>{data.pending}</b>}
          </button>
        ))}
      </nav>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!data && !error && <p>Reading Fleet reports…</p>}
      {data && (
        <>
          {tab==="Container security"&&token&&<ImageSecurity token={token} revision={revision} ask={ask}/>}
          {tab==="Media insights"&&token&&<MediaInsights token={token} revision={revision}/>}
          {tab==="Equipment"&&token&&<Equipment token={token} places={places} revision={revision} ask={ask}/>}
          {tab==="Administrators"&&token&&<SecondAdmin token={token} revision={revision} reload={()=>reload(n=>n+1)}/>}
          {tab === "Overview" && (
            <>
              <div className={s.overview}>
                <div className={s.score}>
                  <div className={s.line}>
                    <ShieldCheck size={21} />
                    Security score
                  </div>
                  <div
                    className={s.ring}
                    style={{ background: "conic-gradient(#6be0c4 " + (data.score ?? 0) + "%,#29485e 0)" }}
                  >
                    <div>
                      <strong>{data.score ?? "—"}</strong>
                      <span>{data.score === null ? "No live sites" : "out of 100"}</span>
                    </div>
                  </div>
                  <p>
                    {data.live} enrolled {data.live === 1 ? "site" : "sites"} scored · {data.counts.simulated}{" "}
                    simulated {data.counts.simulated === 1 ? "site" : "sites"} excluded
                  </p>
                </div>
                <div className={s.card}>
                  <h2>Security controls</h2>
                  {data.controls.map((c) => (
                    <a className={s.control} key={c.id} href={c.link}>
                      <span>
                        {c.label}
                        <small>{c.weight} points</small>
                      </span>
                      <progress value={c.pass} max={c.total || 1} aria-label={c.label} />
                      <b>{c.total ? c.pass + " / " + c.total : "—"}</b>
                      <ArrowUpRight size={15} />
                    </a>
                  ))}
                  <small>
                    Each control earns its weight in proportion to verified checks. Stale or missing evidence earns
                    zero.
                  </small>
                </div>
              </div>
              <div className={s.line}>
                <h2>iPad compliance</h2>
                <button onClick={() => inspect("all")}>
                  {data.enrolled} enrolled <ChevronRight size={16} />
                </button>
              </div>
              <div className={s.cards}>
                {cards.map((k) => (
                  <button key={k} onClick={() => inspect(k)} data-state={k}>
                    <span>
                      {labels[k]} <ChevronRight size={16} />
                    </span>
                    <strong>{data.counts[k]}</strong>
                  </button>
                ))}
              </div>
              <div className={s.links}>
                <button onClick={() => open("Device policies")}>
                  <Layers3 size={18} />
                  Manage device policies <ChevronRight size={16} />
                </button>
                <button onClick={() => open("Approvals")}>
                  {data.pending} pending reviews <ChevronRight size={16} />
                </button>
                <a href="#devices">
                  Firmware coverage <ArrowUpRight size={16} />
                </a>
              </div>
            </>
          )}
          {tab === "Compliance" && (
            <>
              <div className={s.line}>
                <label>
                  Find hotels
                  <input
                    value={q}
                    maxLength={80}
                    placeholder="Name, region or ID"
                    onChange={(e) => {
                      search(e.target.value);
                      go(1);
                    }}
                  />
                </label>
                <label>
                  Show
                  <select
                    value={state}
                    onChange={(e) => {
                      filter(e.target.value);
                      go(1);
                    }}
                  >
                    {Object.entries(labels).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v} ({k === "all" ? data.enrolled : data.counts[k]})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p>
                Compliance covers iPad defaults and overdue check-ins. Security findings are listed separately.
                Room-specific publications can override hotel defaults.
              </p>
              {data.rows.map((h) => {
                const policy = data.rules.find((r) => r.scope === h.scope);
                return (
                  <details key={h.id} className={s.item}>
                    <summary>
                      <span>
                        <b>{h.name}</b>
                        <small>
                          {h.region} · {h.id}
                          {h.simulated ? " · Simulation" : ""}
                        </small>
                      </span>
                      <span data-state={h.compliance}>{labels[h.compliance]}</span>
                      <ChevronRight size={17} />
                    </summary>
                    <div>
                      <p>
                        {h.findings.join(" · ") || "No open findings"}
                        {h.held ? " · Review the hold under Security" : ""}
                      </p>
                      <p>
                        Last report {date(h.received)} · {h.overdue} of {h.tablets} iPads overdue · {h.faults}{" "}
                        device faults
                      </p>
                      <p>
                        Reported defaults · {h.actual ? features(h.actual) : "Unavailable"}
                        <br />
                        Expected · {policy ? place(policy.scope) + " · " + describe(policy) : "No matching policy"}
                      </p>
                      <div className={s.actions}>
                        <button onClick={() => showHotel(h.id)}>
                          Open hotel <ArrowUpRight size={15} />
                        </button>
                        {h.correctable && policy && h.actual && (
                          <button
                            onClick={() =>
                              ask({
                                title: "Correct iPad defaults · " + h.name,
                                detail:
                                  features(h.actual!) +
                                  " → " +
                                  features(policy) +
                                  ". This affects hotel defaults only. Room overrides remain in place.",
                                action: {
                                  kind: "align",
                                  site: h.id,
                                  scope: policy.scope,
                                  revision: policy.revision,
                                  version: h.actual!.version,
                                  access: h.access,
                                },
                                submit: "Request approval",
                              })
                            }
                          >
                            Request correction
                          </button>
                        )}
                        {!h.held && !h.simulated && (
                          <button
                            onClick={() =>
                              ask({
                                title: "Suspend support · " + h.name,
                                detail: holdText,
                                action: { kind: "hold", site: h.id, access: h.access },
                                submit: "Request approval",
                              })
                            }
                          >
                            Request support hold
                          </button>
                        )}
                      </div>
                    </div>
                  </details>
                );
              })}
              {!data.rows.length && <p>No hotels match these filters.</p>}
              <div className={s.line}>
                <button disabled={page <= 1} onClick={() => go(page - 1)}>
                  Previous
                </button>
                <small>
                  Page {page} · {data.total} matches
                </small>
                <button disabled={page * data.size >= data.total} onClick={() => go(page + 1)}>
                  Next
                </button>
              </div>
            </>
          )}
          {tab === "Device policies" && (
            <div className={s.columns}>
              <section className={s.card}>
                <h2>iPad defaults</h2>
                <p>
                  The nearest active organisational policy takes priority. A new policy checks reports without
                  changing any hotel.
                </p>
                <label>
                  Applies to
                  <select value={scope} onChange={(e) => choose(e.target.value)}>
                    {places.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <Editor
                  key={scope + "/" + rule?.revision}
                  scope={scope}
                  rule={rule}
                  ask={(p) => ask({ ...p, title: p.title + " · " + place(scope) })}
                />
              </section>
              <div className={s.card}>
                <h2>Policy register</h2>
                {!data.rules.length && (
                  <p>No central iPad policies yet. Submit a proposal to establish the first baseline.</p>
                )}
                {data.rules.map((r) => (
                  <button className={s.register} key={r.scope} onClick={() => choose(r.scope)}>
                    <span>
                      {place(r.scope)}
                      <small>{describe(r)}</small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ))}
                <a href="#devices">
                  TV and receiver firmware <ArrowUpRight size={16} />
                </a>
                <a href="#standards">
                  Network standards <ArrowUpRight size={16} />
                </a>
              </div>
            </div>
          )}
          {tab === "Approvals" && (
            <>
              <div className={s.line}>
                <h2>Independent review</h2>
                <a href="#audit">
                  Open audit log <ArrowUpRight size={15} />
                </a>
              </div>
              {data.reviewers < 2 && (
                <p className={s.warning}>
                  A second active administrator with MFA is required. Open Administrators to start onboarding. Requests can be saved and withdrawn. They
                  expire after 30 minutes.
                </p>
              )}
              <p>
                Showing up to 50 pending requests and the 25 most recent decisions or expirations. Reviewers cannot
                approve their own requests.
              </p>
              {!data.reviews.length && (
                <p className={s.card}>No requests yet. Review compliance or propose a policy to begin.</p>
              )}
              {data.reviews.map((r) => {
                const decision = (v: string) =>
                  ask({
                    id: r.id,
                    title: v[0].toUpperCase() + v.slice(1) + " · " + names[r.kind],
                    detail:
                      ((r.plan.change.family? r.plan.change.family.toUpperCase()+" · ":"")+(r.kind === "baseline"||r.kind==="equipment" ? place(r.target) : r.target)) +
                      " · " +
                      (r.kind === "hold" ? holdText : describe(r.plan.before) + " → " + describe(r.plan.after)),
                    action: { decision: v },
                    submit: "Confirm " + v,
                  });
                return (
                  <section className={s.card} key={r.id}>
                    <div className={s.line}>
                      <h3>
                        {names[r.kind]} · {(r.plan.change.family? r.plan.change.family.toUpperCase()+" · ":"")+(r.kind === "baseline"||r.kind==="equipment" ? place(r.target) : r.target)}
                      </h3>
                      <b>{r.state}</b>
                    </div>
                    <p>
                      {r.kind === "hold" ? holdText : describe(r.plan.before) + " → " + describe(r.plan.after)}
                    </p>
                    <p>
                      {r.requester} · {date(r.created)} · {r.reason}
                    </p>
                    {r.reviewer && (
                      <p>
                        {r.reviewer} · {r.note}
                      </p>
                    )}
                    {r.task && (
                      <p>
                        Delivery · {r.task.state} {r.task.outcome}
                      </p>
                    )}
                    {r.state === "pending" && (
                      <div className={s.actions}>
                        <small>Expires {date(r.expires)}</small>
                        {r.mine ? (
                          <button onClick={() => decision("withdraw")}>Withdraw</button>
                        ) : (
                          <>
                            <button onClick={() => decision("reject")}>Reject</button>
                            <button className={s.primary} onClick={() => decision("approve")}>
                              Approve
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
            </>
          )}
        </>
      )}
      {prompt && <Confirmation prompt={prompt} close={() => ask(undefined)} send={send} />}
    </div>
  );
}
