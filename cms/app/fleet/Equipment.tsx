import { useEffect, useState } from "react";
import { Cast, Monitor, Router, ChevronRight } from "lucide-react";
import { api } from "../lib/api";
import s from "./adminCentre.module.css";
const groups = { tv: "TVs", cast: "Casting devices", gateway: "Gateways" };
const ops = { restart: "Restart device", diagnose: "Run diagnostics", portal: "Recover guest portal" };
const statuses = { drift: "Out of policy", unknown: "Unverified", aligned: "Compliant", unassigned: "No policy" };
type Group = keyof typeof groups;
type Rule = {
  scope: string;
  revision: number;
  age: number;
  enabled: boolean;
  release: string;
  redundancy: boolean;
  firmware: boolean;
};
type Unit = {
  name: string;
  room: string | null;
  version: string;
  target: string;
  sample: number | null;
  endpoint: string;
  state: keyof typeof statuses;
  findings: string[];
  actions: { operation: keyof typeof ops }[];
};
type Hotel = {
  id: string;
  name: string;
  simulated: boolean;
  held: boolean;
  enabled: boolean;
  scope?: string;
  rows: Unit[];
  total: number;
  drift: number;
  unknown: number;
};
type Response = { hotels: Hotel[]; rules: Rule[]; more: boolean };
type Props = {
  token: string;
  revision: number;
  places: (readonly [string, string])[];
  ask: (p: { action: object; title: string; detail: string; submit: string }) => void;
};
export function Equipment({ token, places, ask, revision }: Props) {
  const [family, select] = useState<Group>("tv"),
    [scope, choose] = useState("all"),
    [page, go] = useState(1),
    [site, focus] = useState(""),
    [offset, skip] = useState(0),
    [q, search] = useState(""),
    [data, save] = useState<Response>(),
    [error, fail] = useState("");
  const gateway = family === "gateway",
    rule = data?.rules.find((x) => x.scope === scope);
  const place = (id: string) => places.find((p) => p[0] === id)?.[1] || id;
  useEffect(() => {
    const c = new AbortController();
    save(undefined);
    fail("");
    const run = async () => {
      try {
        const res = await api<Response>(
          token,
          "/api/fleet/admin-centre/equipment?" +
            new URLSearchParams({
              family,
              ...(site ? { site } : {}),
              page: String(site ? 1 : page),
              offset: String(offset),
              q,
            }),
          { signal: c.signal },
        );
        if (!c.signal.aborted) {
          save(res);
          fail("");
        }
      } catch (e) {
        if (!c.signal.aborted) {
          save(undefined);
          fail((e as Error).message);
        }
      }
    };
    const t = setTimeout(run, 220),
      timer = setInterval(run, 60000);
    return () => {
      clearTimeout(t);
      clearInterval(timer);
      c.abort();
    };
  }, [token, family, site, offset, page, q, revision]);
  const reset = () => {
    focus("");
    skip(0);
  };
  return (
    <>
      <nav className={s.actions} aria-label="Equipment type">
        {(Object.keys(groups) as Group[]).map((f) => {
          const Icon = f === "tv" ? Monitor : f === "gateway" ? Router : Cast;
          return (
            <button
              key={f}
              className={family === f ? s.primary : ""}
              aria-pressed={family === f}
              onClick={() => {
                select(f);
                reset();
                go(1);
              }}
            >
              <Icon size={18} />
              {groups[f]}
            </button>
          );
        })}
      </nav>
      {error && <p role="alert">{error}</p>}
      {!site && (
        <div className={s.line}>
          <label>
            Filter hotels
            <input
              value={q}
              maxLength={80}
              onChange={(e) => {
                search(e.target.value);
                go(1);
              }}
              placeholder="Name, ID or region"
            />
          </label>
          <label>
            Policy scope
            <select value={scope} onChange={(e) => choose(e.target.value)}>
              {places.map(([id, label]) => (
                <option value={id} key={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {data && !site && (
        <form
          className={s.card}
          key={family + scope + rule?.revision}
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const settings = {
              enabled: form.has("enabled"),
              age: Number(form.get("age")),
              firmware: !gateway && form.has("firmware"),
              redundancy: gateway && form.has("redundancy"),
              release: String(form.get("release") ?? "").trim(),
            };
            ask({
              title: groups[family] + " · " + place(scope),
              detail: settings.enabled
                ? "Check every report against a " +
                  settings.age +
                  " second freshness limit. " +
                  (gateway
                    ? "Require default deny, the guest portal and " +
                      (settings.redundancy ? "two healthy uplinks" : "a healthy WAN") +
                      (settings.release ? " · OS " + settings.release : "")
                    : settings.firmware
                      ? "Require online devices matching firmware targets."
                      : "Require online devices.") +
                  " Corrective actions require separate approval."
                : "Retire this rule and inherit the nearest active policy.",
              submit: "Request approval",
              action: { kind: "equipment", family, scope, revision: rule?.revision ?? 0, settings },
            });
          }}
        >
          <div className={s.line}>
            <h2>
              {groups[family]} · {place(scope)}
            </h2>
            <small>{rule ? "Revision " + rule.revision : "No local rule"}</small>
          </div>
          <p>
            {gateway
              ? "Check WAN connectivity, default-deny firewall status and the guest portal. Portal recovery needs local repair permission."
              : "Check availability and age of device observations. Review restarts separately. Firmware changes require a vendor-supported update."}
          </p>
          <div className={s.actions}>
            <label>
              Maximum age (seconds)
              <input type="number" name="age" min={30} max={180} defaultValue={rule?.age ?? 150} required />
            </label>
            {gateway ? (
              <>
                <label>
                  Required OS release
                  <input
                    name="release"
                    defaultValue={rule?.release}
                    placeholder="Any version"
                    pattern="[0-9]+[.][0-9]+[.][0-9]+"
                  />
                </label>
                <label className={s.enabled}>
                  <input type="checkbox" name="redundancy" defaultChecked={rule?.redundancy} />
                  Two healthy uplinks
                </label>
              </>
            ) : (
              <label className={s.enabled}>
                <input type="checkbox" name="firmware" defaultChecked={rule?.firmware} />
                Match model firmware targets
              </label>
            )}
            <label className={s.enabled}>
              <input type="checkbox" name="enabled" defaultChecked={rule?.enabled ?? true} />
              Policy enabled
            </label>
            <button className={s.primary}>Review equipment policy</button>
          </div>
          <small>
            The closest active policy applies. This scope edits policy only. The reports below cover all matching
            hotels.
          </small>
        </form>
      )}
      {site && <button onClick={reset}>Back to hotels</button>}
      {data && !data.hotels.length && <p>No matching hotels.</p>}
      {data?.hotels.map((h) => (
        <section className={s.card} key={h.id}>
          <div className={s.line}>
            <h3>
              {h.name} {h.simulated ? "· Simulation" : ""}
            </h3>
            <b>
              {h.total} reported · {h.drift} out of policy · {h.unknown} unverified
            </b>
          </div>
          <small>
            {h.scope ? "Policy · " + place(h.scope) : "No policy assigned"}
            {h.held ? " · Support suspended" : !h.enabled ? " · Remote controls unavailable" : ""}
          </small>
          {!h.total && <p>No devices reported for this category.</p>}
          {h.rows.map((d) => (
            <details key={d.endpoint} className={s.item}>
              <summary>
                <span>
                  {d.room ? "Room " + d.room + " · " : ""}
                  {d.name}
                  <small>{d.findings.join(" · ") || "No open findings"}</small>
                </span>
                <b data-state={d.state}>{statuses[d.state]}</b>
                <ChevronRight size={16} />
              </summary>
              <div>
                <p>
                  {d.endpoint} · {d.sample ? new Date(d.sample).toLocaleString() : "No observation"}
                </p>
                <p>
                  Version {d.version || "unknown"}
                  {d.target ? " · target " + d.target : ""}
                </p>
                <div className={s.actions}>
                  {d.actions.map((action) => (
                    <button
                      key={action.operation}
                      onClick={() =>
                        ask({
                          title: ops[action.operation] + " · " + h.name,
                          detail: [
                            d.room && "Room " + d.room,
                            d.name,
                            d.endpoint,
                            ...d.findings,
                            action.operation === "diagnose"
                              ? "Read device checks."
                              : "This can interrupt guest service. Confirm a safe maintenance window.",
                          ]
                            .filter(Boolean)
                            .join(" · "),
                          submit: "Request approval",
                          action,
                        })
                      }
                    >
                      {ops[action.operation]}
                    </button>
                  ))}
                  {gateway ? <a href="#gateways">Gateway diagnostics</a> : <a href="#devices">Firmware targets</a>}
                </div>
              </div>
            </details>
          ))}
          {site ? (
            <div className={s.actions}>
              <button disabled={!offset} onClick={() => skip(offset - 25)}>
                Previous devices
              </button>
              <button disabled={offset + 25 >= h.total} onClick={() => skip(offset + 25)}>
                Next devices
              </button>
            </div>
          ) : (
            h.total > 3 && <button onClick={() => focus(h.id)}>All {h.total} devices</button>
          )}
        </section>
      ))}
      {!site && data && (
        <div className={s.line}>
          <button disabled={page === 1} onClick={() => go(page - 1)}>
            Previous hotels
          </button>
          <small>Page {page}</small>
          <button disabled={!data.more} onClick={() => go(page + 1)}>
            Next hotels
          </button>
        </div>
      )}
    </>
  );
}
