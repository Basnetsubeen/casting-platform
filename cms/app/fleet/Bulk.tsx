import { BrandFilter, brandParams, type Brand } from "./BrandFilter";
import { WirelessEditor, WirelessReview, type Wireless, type Transition } from "./Wireless";
import { useState, useEffect, type ReactNode } from "react";
import { MonitorPlay, Tablet, Radio, History, ArrowLeft, Layers, RotateCcw, Send, Check } from "lucide-react";
import type { Client, Detail, List } from "./Dashboard";
import { ScreenDelivery, type ScreenResult } from "./ScreenDelivery";
import "./bulk.css";

type Page = {
  title: string;
  subtitle: string;
  color: string;
  font: string;
  shape: string;
  clock: boolean;
  weather: boolean;
  art: string;
};
type Policy = { tv: boolean; radio: boolean; cast: boolean };
type Patch = { wifi?: Wireless; lineup?: number[] | null; landing?: Page | null; tablet?: Policy | null };
type Target = { id: string; name: string; rooms: string[] | null };
type Summary = { id: string; title: string; actor: string; submitted: string | null; rollbackOf: string | null };
type Mark = {
  number: string;
  revision: number;
  lineupId: string | null;
  landingId: string | null;
  tabletId: string | null;
};
type Site = {
  id: string;
  name: string;
  rooms: Mark[];
  previous?: Mark[];
  wifi?: Transition;
  channels: { number: number; kind: string; name: string }[];
};
type Batch = Summary & {
  plan: { changes: Patch; hotels: Site[] };
  tasks?: { hotelId: string; state: string; outcome: string | null; finished: string | null }[];
  /** Why the waiting hotels cannot be sent yet. Null: ready. Absent: none are waiting. */
  hold?: string | null;
};
type Log = { rows: Summary[]; more: boolean };
export type BatchResponse = Batch | Log | ScreenResult;

const labels = { lineup: "IPTV lineup", landing: "TV landing page", tablet: "iPad settings" };
type Field = keyof typeof labels;
const modes = ["Keep current", "Publish", "Use hotel defaults"];
const at = (d: string | null) => (d ? new Date(d).toLocaleString() : "");
const count = (batch: Batch) => batch.plan.hotels.reduce((n, h) => n + h.rooms.length, 0);
const pending = (batch: Batch) => batch.tasks?.some((t) => ["queued", "claimed"].includes(t.state));
const friendly = (error: unknown) => (error instanceof Error ? error.message : "Unable to load the fleet.");
function CheckBox({
  checked,
  set,
  children,
}: {
  checked: boolean;
  set: (v: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="bp-check">
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} />
      {children}
    </label>
  );
}
function Screen({ page }: { page: Page }) {
  return (
    <div className={"bp-screen " + page.font + " " + page.art}>
      <span>
        <b
          style={{
            background: page.color,
            borderRadius: page.shape === "square" ? 0 : page.shape === "pill" ? 24 : 6,
          }}
        >
          TV home
        </b>{" "}
        {page.art === "skyline" ? "Skyline" : "Property artwork"}
      </span>
      <div>
        <strong>{page.title}</strong>
        <p>{page.subtitle}</p>
      </div>
      <span>
        {page.clock ? "18:30" : ""} {page.weather ? ", Weather" : ""}
      </span>
    </div>
  );
}
function RoomPicker({
  call,
  target,
  apply,
  cancel,
}: {
  call: Client;
  target: Target;
  apply: (rooms: string[]) => void;
  cancel: () => void;
}) {
  const [all, load] = useState<string[]>([]),
    [selected, set] = useState<string[]>(target.rooms ?? []),
    [q, search] = useState(""),
    [error, fail] = useState("");
  useEffect(() => {
    const ctl = new AbortController();
    call("/" + target.id, undefined, ctl.signal)
      .then((data) => {
        const rooms = (data as Detail).inventory?.configuration?.publishing;
        if (!rooms) throw Error("Bulk publishing is unavailable at this hotel.");
        load(rooms.map((r) => r.number));
      })
      .catch((e) => {
        if (!ctl.signal.aborted) fail(friendly(e));
      });
    return () => ctl.abort();
  }, [call, target.id]);
  const options = all.filter((n) => n.toLowerCase().includes(q.toLowerCase()));
  const chosen = new Set(selected);
  return (
    <div className="fl-panel bp-card">
      <h2>Choose rooms, {target.name}</h2>
      {error && <p role="alert">{error}</p>}
      <div className="fl-actions">
        <input
          type="search"
          aria-label="Filter room numbers"
          placeholder="Find a room"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        <button className="fl-btn" onClick={() => set(Array.from(new Set([...selected, ...options])))}>
          Select matching
        </button>
        <button className="fl-btn" onClick={() => set([])}>
          Clear
        </button>
      </div>
      <div className="bp-rooms">
        {options.map((n) => (
          <CheckBox
            key={n}
            checked={chosen.has(n)}
            set={(yes) => set(yes ? [...selected, n] : selected.filter((s) => s !== n))}
          >
            Room {n}
          </CheckBox>
        ))}
      </div>
      <div className="fl-actions">
        <button className="fl-btn" onClick={cancel}>
          Cancel
        </button>
        <button
          className="fl-btn fl-primary"
          disabled={!selected.length || !!error}
          onClick={() => apply(selected)}
        >
          Use selected rooms ({selected.length})
        </button>
      </div>
    </div>
  );
}
export function Picker({
  routing=false,
  wireless,
  call,
  targets,
  update,
  pick,
  open,
}: {
  routing?: boolean;
  wireless: boolean;
  pick?: Target;
  open: (v?: Target) => void;
  call: Client;
  targets: Target[];
  update: (v: Target[]) => void;
}) {
  const [query, search] = useState(""),
    [page, go] = useState(1),
    [data, load] = useState<List>(),
    [brand, setBrand] = useState(""),
    [brands, setBrands] = useState<Brand[]>([]),
    [error, fail] = useState("");
  useEffect(() => {
    const ctl = new AbortController();
    load(undefined);
    fail("");
    const timer = setTimeout(
      () =>
        call("?" + new URLSearchParams({ q: query, page: String(page), filter: "all", ...brandParams(brand) }), undefined, ctl.signal)
          .then((d) => {
            if (!ctl.signal.aborted) { load(d as List); setBrands((d as List).brands); }
          })
          .catch((e) => {
            if (!ctl.signal.aborted) fail(friendly(e));
          }),
      200,
    );
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [query, page, call, brand]);
  const available =
    data?.rows.filter((r) => ["healthy", "attention"].includes(r.status) && (wireless || r.rooms > r.inactive)) ?? [];
  const change = (id: string, rooms: string[] | null) => {
    update(targets.map((t) => (t.id === id ? { ...t, rooms } : t)));
    open(undefined);
  };
  if (pick)
    return (
      <RoomPicker
        call={call}
        target={pick}
        cancel={() => open(undefined)}
        apply={(rooms) => change(pick.id, rooms)}
      />
    );
  return (
    <section className="fl-panel bp-card">
      <h2>{wireless ? "Hotels" : "Hotels & rooms"}</h2>
      <BrandFilter brands={brands} value={brand} change={v => { load(undefined); setBrand(v); go(1); }} />
      {brand && targets.length > 0 && <p>Filtering keeps previous selections. Review all selected hotels below.</p>}
      <input
        type="search"
        aria-label="Search hotels"
        maxLength={100}
        placeholder="Hotel name, region or ID"
        value={query}
        onChange={(e) => {
          go(1);
          search(e.target.value);
        }}
      />
      <div className="fl-actions">
        <button
          className="fl-link"
          disabled={!available.length}
          onClick={() =>
            update([
              ...targets,
              ...available
                .filter((h) => !targets.some((t) => t.id === h.id))
                .map(({ id, name }) => ({ id, name, rooms: null })),
            ])
          }
        >
          Select reporting hotels on page
        </button>
        <button className="fl-link" onClick={() => update([])}>
          Clear selection
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="bp-list">
        {data?.rows.map((h) => (
          <label key={h.id} className="bp-site">
            <input
              type="checkbox"
              aria-label={h.name}
              checked={targets.some((t) => t.id === h.id)}
              disabled={!available.includes(h) && !targets.some((t) => t.id === h.id)}
              onChange={(e) =>
                update(
                  e.target.checked
                    ? [...targets, { id: h.id, name: h.name, rooms: null }]
                    : targets.filter((t) => t.id !== h.id),
                )
              }
            />
            <span>
              {h.name}
              <small>
                {h.id}, {h.region}
              </small>
            </span>
            <small>{available.includes(h) ? h.rooms - h.inactive + " rooms" : h.status}</small>
          </label>
        ))}
        {data && !data.total && "No matching hotels."}
      </div>
      <div className="fl-actions">
        <button className="fl-btn" disabled={page === 1} onClick={() => go(page - 1)}>
          Previous
        </button>
        Page {page}
        <button className="fl-btn" disabled={!data || page * data.size >= data.total} onClick={() => go(page + 1)}>
          Next
        </button>
      </div>
      <h3>Selected hotels, {targets.length}</h3>
      {!targets.length && <p>{routing ? "Choose up to 100 gateways." : wireless ? "Wi-Fi changes apply to the whole property." : "Select a hotel to include all its active rooms or choose individual rooms."}</p>}
      <div className="bp-list">
        {targets.map((t) => (
          <div className="bp-selected" key={t.id}>
            <strong>{t.name}</strong>
            <small>{wireless ? "Whole hotel" : t.rooms ? t.rooms.join(", ") : "All active rooms"}</small>
            <div className="fl-actions">
              {!wireless && <button className="fl-link" onClick={() => open(t)}>
                Choose rooms
              </button>}
              {t.rooms && (
                <button className="fl-link" onClick={() => change(t.id, null)}>
                  All rooms
                </button>
              )}
              <button className="fl-link" onClick={() => update(targets.filter((x) => x.id !== t.id))}>
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Catalog({
  target,
  call,
  value,
  update,
}: {
  target: Target;
  call: Client;
  value: string;
  update: (v: string) => void;
}) {
  const [items, load] = useState<Site["channels"]>(),
    [error, fail] = useState(""),
    [query, search] = useState("");
  useEffect(() => {
    const ctl = new AbortController();
    call("/" + target.id, undefined, ctl.signal)
      .then((data) => {
        const config = (data as Detail).inventory?.configuration;
        if (!config?.publishing) throw Error("Publishing unavailable at this hotel.");
        if (!ctl.signal.aborted) load(config.channels.filter((c) => c.isActive));
      })
      .catch((e) => {
        if (!ctl.signal.aborted) fail(friendly(e));
      });
    return () => ctl.abort();
  }, [target.id, call]);
  const chosen = new Set(
    value
      .split(/[,\s]+/)
      .filter(Boolean)
      .map(Number),
  );
  return (
    <details>
      <summary>Browse channels, {target.name}</summary>
      {error ? (
        <p role="alert">{error}</p>
      ) : !items ? (
        <p>Loading channels…</p>
      ) : (
        <>
          <input
            type="search"
            placeholder="Find a channel"
            aria-label="Find a channel"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="bp-list">
            {items
              .filter((c) =>
                (c.number + " " + c.name + " " + c.kind).toLowerCase().includes(query.trim().toLowerCase()),
              )
              .map((c) => (
                <CheckBox
                  key={c.number}
                  checked={chosen.has(c.number)}
                  set={(v) => {
                    if (v) chosen.add(c.number);
                    else chosen.delete(c.number);
                    update(
                      Array.from(chosen)
                        .sort((a, b) => a - b)
                        .join(", "),
                    );
                  }}
                >
                  {c.number}, {c.name}, {c.kind}
                </CheckBox>
              ))}
            {!items.length && <p>No active channels.</p>}
          </div>
        </>
      )}
    </details>
  );
}
function Contents({ patch }: { patch: Patch }) {
  return (
    <div className="bp-contents">
      {patch.landing && <Screen page={patch.landing} />}
      {patch.lineup && (
        <p>
          <b>Channels</b>, {patch.lineup.join(", ")}
        </p>
      )}
      {patch.tablet && (
        <p>
          <b>Room iPads</b>, Live TV {patch.tablet.tv ? "on" : "off"}, Radio {patch.tablet.radio ? "on" : "off"}{" "}
         , Cast {patch.tablet.cast ? "on" : "off"}
        </p>
      )}
      {(Object.keys(labels) as Field[]).map(
        (k) => patch[k] === null && <p key={k}>{labels[k]}, Use hotel defaults</p>,
      )}
    </div>
  );
}
export function Bulk({ call, wireless = false }: { call: Client; wireless?: boolean }) {
  const [wifi, editWifi] = useState<Wireless>({design:{},plans:[]});
  const [uploading, upload] = useState(false);
  const [pick, open] = useState<Target>();
  const [targets, update] = useState<Target[]>([]),
    [name, title] = useState(""),
    [numbers, lineup] = useState("");
  const [mode, setMode] = useState({ lineup: 0, landing: 0, tablet: 0 });
  const [page, design] = useState<Page>({
    title: "Welcome to your stay",
    subtitle: "Discover the hotel from your room",
    clock: true,
    weather: true,
    color: "#9b4b37",
    font: "classic",
    shape: "pill",
    art: "skyline",
  });
  const [settings, set] = useState<Policy>({ tv: true, radio: true, cast: true });
  const [view, show] = useState<"edit" | "preview" | "history" | "detail">("edit");
  const [batch, select] = useState<Batch>(),
    [log, history] = useState<Log>(),
    [pageNo, go] = useState(1);
  const [offset, setOffset] = useState(0);
  // Hotels that go first in a staged publication. Undefined sends to every hotel at once.
  const [first, stage] = useState<string[]>();
  const [restore, choose] = useState<string[]>([]),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  const start = (v: typeof view) => {
    setOffset(0);
    show(v);
    fail("");
    window.scrollTo(0, 0);
  };
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    lock(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(friendly(e));
      window.scrollTo(0, 0);
    } finally {
      lock(false);
    }
  };
  const request = async (path: string, body?: object) =>
    (await call("/bulk/" + path, body, AbortSignal.timeout(35000))) as Batch;
  const logs = (p = 1) =>
    run(async () => {
      const data = await call("/bulk/history?page=" + p + (wireless ? "&scope=wifi" : "&scope=rooms"));
      history(data as Log);
      go(p);
      start("history");
    });
  const detail = (id: string) =>
    run(async () => {
      select(await request("history/" + id));
      choose([]);
      start("detail");
    });
  useEffect(() => {
    const waiting = batch?.hold !== undefined;
    if (!batch || view !== "detail" || !(pending(batch) || waiting)) return;
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const data = await call("/bulk/history/" + batch.id + "/results", undefined, ctl.signal);
        if (!ctl.signal.aborted) select({ ...batch, tasks: (data as Batch).tasks, hold: (data as Batch).hold });
      } catch {
        if (!ctl.signal.aborted) fail("Could not refresh. Reopen the publication from history.");
      }
    }, pending(batch) ? 2500 : 15000);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [batch, view, call]);
  const preview = () =>
    run(async () => {
      const changes: Patch = {};
      if (mode.lineup)
        changes.lineup =
          mode.lineup === 2
            ? null
            : numbers
                .trim()
                .split(/[,\s]+/)
                .map(Number);
      if (mode.landing) changes.landing = mode.landing === 2 ? null : page;
      if (mode.tablet) changes.tablet = mode.tablet === 2 ? null : settings;
      if (wireless) changes.wifi = wifi;
      select(
        await request("preview", {
          title: name,
          changes,
          targets: targets.map(({ id, rooms }) => ({ id, rooms })),
        }),
      );
      stage(changes.landing !== undefined && targets.length > 1 ? [] : undefined);
      start("preview");
    });
  const commit = () =>
    run(async () => {
      if (!batch) return;
      await request("submit/" + batch.id, { confirmed: true, ...(first && { first }) });
      const id = batch.id;
      choose([]);
      open(undefined);
      update([]);
      title("");
      editWifi({design:{},plans:[]});
      setMode({ lineup: 0, tablet: 0, landing: 0 });
      // Confirmation freezes this exact preview. Only fetch the small set of outcomes.
      select(batch);
      start("detail");
      const result = await request("history/" + id + "/results");
      select({ ...batch, submitted: result.submitted, tasks: result.tasks, hold: result.hold });
    });
  const release = () =>
    run(async () => {
      if (!batch) return;
      await request("continue/" + batch.id, { confirmed: true });
      const result = await request("history/" + batch.id + "/results");
      select({ ...batch, tasks: result.tasks, hold: result.hold });
    });
  const rollback = () =>
    run(async () => {
      if (!batch) return;
      select(await request("rollback/" + batch.id, { hotels: restore }));
      stage(undefined);
      start("preview");
    });
  const option = (k: Field, icon: ReactNode, body: ReactNode) => (
    <div className="bp-option">
      <label>
        {icon}
        {labels[k]}
        <select
          aria-label={labels[k]}
          value={mode[k]}
          onChange={(e) => setMode({ ...mode, [k]: Number(e.target.value) })}
        >
          {modes.map((s, i) => (
            <option key={s} value={i}>
              {s}
            </option>
          ))}
        </select>
      </label>
      {mode[k] === 1 && body}
    </div>
  );
  const ready =
    !pick &&
    targets.length > 0 &&
    name.trim() &&
    (wireless ? (!uploading && (Object.keys(wifi.design).length || wifi.plans.length)) : Object.values(mode).some(Boolean)) &&
    (mode.lineup !== 1 || numbers.trim()) &&
    (mode.landing !== 1 || page.title.trim());
  return (
    <div className="bp">
      <div className="fl-flex bp-title">
        <h1>{wireless ? "Guest Wi-Fi" : "Bulk publishing"}</h1>
        <div className="fl-actions">
          <button disabled={busy} className="fl-btn" onClick={() => start("edit")}>
            <Layers size={17} />
            Compose
          </button>
          <button disabled={busy || uploading} className="fl-btn" onClick={() => logs()}>
            <History size={17} />
            Publication history
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="fl-warning">
          {error}
        </p>
      )}
      {view === "edit" && (
        <div className="bp-grid">
          <Picker wireless={wireless} pick={pick} open={open} call={call} targets={targets} update={update} />
          <section className="fl-panel bp-card">
            <h2>{wireless ? "Hotel-wide publication" : "Guest experience"}</h2>
            <label>
              Publication name
              <input
                placeholder="e.g. Summer guest experience"
                maxLength={90}
                value={name}
                onChange={(e) => title(e.target.value)}
              />
            </label>
            {wireless ? <WirelessEditor call={call} value={wifi} update={editWifi} hotel={targets[0]?.id} uploading={upload} busy={uploading || busy}/> : <>
            {option(
              "lineup",
              <Radio />,
              <>
                <label>
                  Channel numbers
                  <input value={numbers} onChange={(e) => lineup(e.target.value)} placeholder="1, 2, 7, 12" />
                </label>
                {targets[0] && (
                  <Catalog key={targets[0].id} target={targets[0]} call={call} value={numbers} update={lineup} />
                )}
                <p>
                  Include only these active TV and radio channels. Each hotel uses its own sources. Review the
                  channel names before publishing.
                </p>
              </>,
            )}
            {option(
              "landing",
              <MonitorPlay />,
              <>
                <label>
                  Welcome title
                  <input
                    maxLength={70}
                    value={page.title}
                    onChange={(e) => design({ ...page, title: e.target.value })}
                  />
                </label>
                <label>
                  Subtitle
                  <input
                    maxLength={120}
                    value={page.subtitle}
                    onChange={(e) => design({ ...page, subtitle: e.target.value })}
                  />
                </label>
                <div className="fl-actions">
                  {(["font", "shape", "art"] as const).map((k, i) => (
                    <label key={k}>
                      {["Font", "Tile style", "Artwork"][i]}
                      <select value={page[k]} onChange={(e) => design({ ...page, [k]: e.target.value })}>
                        {[
                          ["classic", "modern", "rounded"],
                          ["pill", "square", "rounded"],
                          ["skyline", "property"],
                        ][i].map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                  <label>
                    Tile colour
                    <input
                      type="color"
                      value={page.color}
                      onChange={(e) => design({ ...page, color: e.target.value })}
                    />
                  </label>
                </div>
                <div className="fl-actions">
                  {(["clock", "weather"] as const).map((k) => (
                    <CheckBox key={k} checked={page[k]} set={(v) => design({ ...page, [k]: v })}>
                      {k === "clock" ? "Clock" : "Weather"}
                    </CheckBox>
                  ))}
                </div>
                <Screen page={page} />
                <p>
                  Layout preview. Each TV keeps its class navigation, hotel branding and supported playback modes.
                </p>
              </>,
            )}
            {option(
              "tablet",
              <Tablet />,
              <div className="fl-actions">
                {(["tv", "radio", "cast"] as const).map((k, i) => (
                  <CheckBox key={k} checked={settings[k]} set={(v) => set({ ...settings, [k]: v })}>
                    {["Live TV", "Radio", "Cast & AirPlay"][i]}
                  </CheckBox>
                ))}
              </div>,
            )}
            <p>
              Room overrides stay in place until you restore them or choose hotel defaults. Only the rooms shown in
              the preview will change.
            </p>
            </>}
            <button className="fl-btn fl-primary" disabled={busy || !ready} onClick={preview}>
              Preview changes
            </button>
          </section>
        </div>
      )}
      {view === "history" && (
        <section className="fl-panel bp-card">
          <h2>{wireless ? "Guest Wi-Fi" : "Room"} publication history</h2>
          {log?.rows.map((b) => (
            <button key={b.id} className="bp-record" onClick={() => detail(b.id)}>
              <span>
                <strong>{b.title}</strong>
                <small>
                  {b.actor}, {at(b.submitted)}
                </small>
              </span>
              View results
            </button>
          ))}
          {!log?.rows.length && <p>No published batches yet.</p>}
          <div className="fl-actions">
            <button className="fl-btn" disabled={pageNo === 1 || busy} onClick={() => logs(pageNo - 1)}>
              Previous
            </button>
            Page {pageNo}
            <button className="fl-btn" disabled={!log?.more || busy} onClick={() => logs(pageNo + 1)}>
              Next
            </button>
          </div>
        </section>
      )}
      {batch && (view === "preview" || view === "detail") && (
        <section className="fl-panel bp-card">
          <h2>{view === "preview" ? "Review before sending" : "Delivery results"}: {batch.title}</h2>
          <p>
            {batch.plan.hotels.length} {batch.plan.hotels.length === 1 ? "hotel" : "hotels"}, {batch.plan.changes.wifi ? "Hotel-wide Wi-Fi" : count(batch) + (count(batch) === 1 ? " room" : " rooms")}, {batch.actor} {at(batch.submitted)}
          </p>
          {batch.plan.changes.wifi ? (
            <p>{batch.rollbackOf ? "Restore the prior portal and plan assignments. Newer changes and plans in use are protected." : "Review changes at each hotel. Local guest sessions and access codes are not sent to the fleet."}</p>
          ) : batch.rollbackOf ? (
            <p>
              Restore the previous room assignments for{" "}
              {Object.keys(batch.plan.changes)
                .map((k) => labels[k as Field])
                .join(", ")}
              . Newer publications are protected.
            </p>
          ) : (
            <Contents patch={batch.plan.changes} />
          )}
          {view === "detail" && !batch.rollbackOf && (
            <p>
              Select completed hotels below to preview a rollback. Check unconfirmed results locally before
              retrying.{" "}
              <button
                className="fl-link"
                disabled={!batch.tasks?.some((t) => t.state === "completed")}
                onClick={() =>
                  choose(batch.tasks?.filter((t) => t.state === "completed").map((t) => t.hotelId) ?? [])
                }
              >
                Select all completed
              </button>
            </p>
          )}
          {view === "preview" && !batch.rollbackOf && batch.plan.hotels.length > 1 && (
            <fieldset className="bp-stages">
              <legend>How to send</legend>
              <label className="bp-check">
                <input type="radio" name="stages" checked={!first} onChange={() => stage(undefined)} />
                All hotels at once
              </label>
              <label className="bp-check">
                <input type="radio" name="stages" checked={!!first} onChange={() => stage([])} />
                A few hotels first
              </label>
              {!first && batch.plan.changes.landing !== undefined &&
                <p>All hotels will receive the change without waiting for screen confirmations.</p>}
              {first && (
                <p>
                  Choose the first hotels below. The others wait until these confirm the change and stay healthy for 10
                  minutes. You then send the rest.
                  {batch.plan.changes.landing !== undefined && " Each selected room needs an enrolled TV. All paired TVs must confirm the new home screen before you can continue."}
                </p>
              )}
            </fieldset>
          )}
          {view === "detail" && batch.hold !== undefined && (
            <div className="bp-hold" role="status">
              <strong>
                {batch.plan.hotels.length - (batch.tasks?.length ?? 0)} waiting,{" "}
                {batch.hold === null ? "The first hotels are healthy" : "Not ready to continue"}
              </strong>
              <p>{batch.hold ?? "You can now send this publication to the other hotels."}</p>
              <button className="fl-btn fl-primary" disabled={busy || batch.hold !== null} onClick={release}>
                <Send size={16} />
                Send to the other hotels
              </button>
            </div>
          )}
          {batch.plan.hotels.length > 25 && (
            <div className="fl-actions">
              <button className="fl-btn" disabled={!offset} onClick={() => setOffset(offset - 25)}>
                Previous hotels
              </button>
              Hotels {offset + 1}–{Math.min(offset + 25, batch.plan.hotels.length)} of {batch.plan.hotels.length}
              <button
                className="fl-btn"
                disabled={offset + 25 >= batch.plan.hotels.length}
                onClick={() => setOffset(offset + 25)}
              >
                Next hotels
              </button>
            </div>
          )}
          {!!batch.tasks?.length && (
            <p role="status">
              {batch.tasks.filter((t) => t.state === "completed").length} completed,{" "}
              {batch.tasks.filter((t) => ["queued", "claimed"].includes(t.state)).length} pending,{" "}
              {batch.tasks.filter((t) => !["completed", "queued", "claimed"].includes(t.state)).length} need
              attention
            </p>
          )}
          {batch.plan.hotels.slice(offset, offset + 25).map((h) => {
            const t = batch.tasks?.find((x) => x.hotelId === h.id);
            return (
              <div key={h.id} className="bp-result">
                <div className="fl-flex">
                  <strong>
                    {h.name}, {h.id}, {h.wifi ? "Guest Wi-Fi" : h.rooms.length + (h.rooms.length === 1 ? " room" : " rooms")}
                  </strong>
                  {t && (
                    <span className="fl-actions">
                      {t.state === "completed" && <Check size={17} />} {t.state} {at(t.finished)}
                    </span>
                  )}
                  {!t && view === "detail" && batch.hold !== undefined && <span>waiting</span>}
                  {first && view === "preview" && (
                    <CheckBox
                      checked={first.includes(h.id)}
                      set={(v) => stage(v ? [...first, h.id] : first.filter((x) => x !== h.id))}
                    >
                      Send first
                    </CheckBox>
                  )}
                </div>
                {t?.outcome && <p>{t.outcome}</p>}
                {t?.state === "completed" && batch.plan.changes.landing !== undefined &&
                  <ScreenDelivery key={batch.id + h.id} call={call} batch={batch.id} hotel={h.id}/>}
                {h.channels.length > 0 && (
                  <p>{h.channels.map((c) => c.number + " " + c.name + " (" + c.kind + ")").join(", ")}</p>
                )}
                {h.wifi ? <WirelessReview wifi={h.wifi}/> : <details open={batch.plan.hotels.length <= 4 && h.rooms.length <= 20}>
                  <summary>Room assignments</summary>
                  <p>{h.rooms.map((r) => r.number).join(", ")}</p>
                  <p>
                    {h.rooms.filter((r) => r.lineupId).length} lineup overrides,{" "}
                    {h.rooms.filter((r) => r.landingId).length} TV overrides,{" "}
                    {h.rooms.filter((r) => r.tabletId).length} iPad overrides before this action
                  </p>
                  {h.previous &&
                    Object.keys(batch.plan.changes).map((k) => {
                      const prior = h.previous!.filter((r) => r[(k + "Id") as keyof Mark]);
                      return (
                        <p key={k}>
                          <b>{labels[k as Field]}</b>, {h.previous!.length - prior.length} using hotel defaults
                          {prior.length > 0 &&
                            ", Restore prior overrides in " + prior.map((r) => r.number).join(", ")}
                        </p>
                      );
                    })}
                </details>}
                {t?.state === "completed" && !batch.rollbackOf && (
                  <CheckBox
                    checked={restore.includes(h.id)}
                    set={(v) => choose(v ? [...restore, h.id] : restore.filter((x) => x !== h.id))}
                  >
                    Restore {h.name}
                  </CheckBox>
                )}
              </div>
            );
          })}
          <div className="fl-actions">
            {view === "preview" ? (
              <>
                <button
                  disabled={busy}
                  className="fl-btn"
                  onClick={() => (batch.rollbackOf ? detail(batch.rollbackOf) : start("edit"))}
                >
                  <ArrowLeft size={16} />
                  Back
                </button>
                <button
                  disabled={busy || (!!first && (!first.length || first.length === batch.plan.hotels.length))}
                  className="fl-btn fl-primary"
                  onClick={commit}
                >
                  <Send size={16} />
                  {batch.rollbackOf
                    ? "Confirm rollback"
                    : first
                      ? "Send to the first hotels (" + first.length + ")"
                      : "Confirm publication"}
                </button>
                <small>Preview expires in 10 minutes. Each hotel applies its changes together.</small>
              </>
            ) : (
              <>
                <button className="fl-btn" disabled={busy} onClick={() => detail(batch.id)}>
                  Refresh results
                </button>
                {!batch.rollbackOf && (
                  <button disabled={busy || !restore.length} className="fl-btn fl-primary" onClick={rollback}>
                    <RotateCcw size={16} />
                    Preview rollback
                  </button>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
