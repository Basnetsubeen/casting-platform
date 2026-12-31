import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, X, BellRing, Mail, CalendarDays, Clock } from "lucide-react";
import { api } from "../lib/api";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import css from "./hotelGuest.module.css";

const endpoint = "/api/fleet/guest-settings/";
const teams = {
  wifi: "Wi-Fi",
  cast: "Casting",
  launch: "Receiver app",
  iptv: "IPTV",
  room: "Room controls",
  reporting: "Hotel reporting",
};
const thresholds = [
  ["minimumFailures", "Minimum failures", 1, 1000],
  ["failurePercent", "Failure rate (%)", 1, 100],
  ["minimumConfirmed", "Minimum confirmations", 1, 1000],
  ["slowPercent", "Slow confirmations (%)", 1, 100],
  ["baselineMinimum", "Prior 24 h minimum", 10, 100000],
  ["dropPoints", "Drop (percentage points)", 1, 100],
  ["minimumTimeouts", "Minimum timeouts", 1, 1000],
  ["timeoutPercent", "Timeout rate (%)", 1, 100],
  ["launchTimeoutPercent", "App launch timeout rate (%)", 1, 100],
] as const;
type Limits = Record<(typeof thresholds)[number][0], number>;
type Policy = Limits & {
  silenceMinutes: number;
  enabled: boolean;
  delay: number | null;
  urgent: number | null;
  delivery: string;
  primary: string[];
  escalation: string[];
  teams: Record<string, string[]>;
  report: { frequency: string; time: string; zone: string; weekday: number; recipients: string[] };
};
type Status = {
  version: number;
  actor: string;
  name: string;
  settings: Policy;
  nextReport: string | null;
  simulated: boolean;
  smtpReady: boolean;
  fleet: { enabled: boolean; email: string; delay: number; urgent: number };
  recent: { kind: string; updated: string; attempts: number; state: string; scheduled: string }[];
};
const tabs = ["Thresholds", "Routing", "Reports", "Delivery"];
const icons = [BellRing, Mail, CalendarDays, Clock];
const when = (value: string, zone: string) =>
  new Date(value).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: zone });
const msg = (e: unknown) => (e instanceof Error ? e.message : "Unable to reach the fleet service.");
function address(label: string, name: string, value: string[] = [], required = false) {
  return (
    <label key={name}>
      {label}
      <input
        name={name}
        type="email"
        multiple
        placeholder="name@hotel.example"
        required={required}
        defaultValue={value.join(", ")}
      />
    </label>
  );
}

function Editor({ id, onSave }: { id: string; onSave: () => void }) {
  const { token } = useCmsAuth();
  const [data, set] = useState<Status>(),
    [tab, select] = useState(0),
    [error, fail] = useState(""),
    [note, say] = useState("");
  const [busy, lock] = useState(false),
    [mode, route] = useState("inherit"),
    [freq, schedule] = useState("off");
  const [preview, show] = useState(""),
    [revision, reload] = useState(0);
  const path = endpoint + encodeURIComponent(id);
  useEffect(() => {
    let ignore = false;
    if (!token) return;
    api<Status>(token, path)
      .then((d) => {
        if (ignore) return;
        set(d);
        route(d.settings.delivery);
        schedule(d.settings.report.frequency);
        fail("");
      })
      .catch((e) => {
        if (!ignore) fail(msg(e));
      });
    return () => {
      ignore = true;
    };
  }, [path, token, revision]);
  if (!data) return <p role="status">{error || "Loading hotel settings…"}</p>;
  const d = data,
    s = d.settings;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!token || busy) return;
    const f = new FormData(e.currentTarget);
    const read = (key: string) => String(f.get(key) ?? "").trim();
    const list = (key: string) =>
      read(key)
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
    const silenceMinutes = Number(read("silenceMinutes"));
    if (silenceMinutes > 0 && silenceMinutes < 3) {
      select(0);
      fail("Choose 3 to 1,440 minutes, or 0 to disable missing report alerts.");
      return;
    }
    const settings = {
      ...s,
      silenceMinutes,
      ...Object.fromEntries(thresholds.map(([k]) => [k, Number(read(k))])),
      enabled: f.has("enabled"),
      delay: read("delay") ? Number(read("delay")) : null,
      urgent: read("urgent") ? Number(read("urgent")) : null,
      delivery: mode,
      primary: list("primary"),
      escalation: list("escalation"),
      teams: Object.fromEntries(Object.keys(teams).map((k) => [k, list(k)])),
      report: {
        frequency: freq,
        time: read("time"),
        zone: read("zone"),
        weekday: Number(read("weekday")),
        recipients: list("recipients"),
      },
    };
    lock(true);
    fail("");
    say("");
    try {
      const result = await api<{ version: number; nextReport: string | null }>(token, path, {
        method: "POST",
        body: { version: d.version, settings },
      });
      set({ ...d, ...result, settings });
      say("Settings saved for " + d.name + ".");
      reload((v) => v + 1);
      onSave();
    } catch (e) {
      fail(msg(e));
    } finally {
      lock(false);
    }
  }
  async function previewReport() {
    if (!token) return;
    lock(true);
    fail("");
    show("");
    try {
      const r = await api<{ text: string }>(
        token,
        path +
          "/preview?frequency=" +
          (freq === "weekly" ? "weekly" : "daily") +
          "&source=" +
          (d.simulated ? "simulated" : "live"),
      );
      show(r.text);
    } catch (e) {
      fail(msg(e));
    } finally {
      lock(false);
    }
  }
  return (
    <form
      key={d.version}
      onSubmit={submit}
      onChange={() => say("")}
      onInvalidCapture={(e) => {
        const n = (e.target as HTMLElement).closest("fieldset")?.dataset.step;
        if (n) select(Number(n));
        fail("Check the highlighted field before saving.");
      }}
    >
      <div className={css.summary}>
        <strong>{d.name}</strong>
        <span>
          Revision {d.version}, {d.actor}
        </span>
      </div>
      {d.simulated && (
        <p className={css.warning}>Simulation, Email is suppressed. Previews use test data.</p>
      )}
      {!d.smtpReady && (
        <p className={css.warning}>
          Fleet SMTP is unconfigured. Settings can be saved, but live delivery requires a mail server.
        </p>
      )}
      {!d.fleet.enabled && (
        <p className={css.warning}>Fleet automation is paused. Scheduled reports run independently.</p>
      )}
      <div className={css.tabs}>
        {tabs.map((name, i) => {
          const Icon = icons[i];
          return (
            <button key={name} type="button" aria-pressed={tab === i} onClick={() => select(i)}>
              <Icon size={16} />
              {name}
            </button>
          );
        })}
      </div>
      <fieldset hidden={tab !== 0} data-step="0">
        <label className={css.toggle}>
          <input type="checkbox" name="enabled" defaultChecked={s.enabled} />
          Enable guest and hotel reporting alerts
        </label>
        <p>
          Open one incident after the same threshold is crossed in two fresh readings. Each pair below works
          together.
        </p>
        <div className={css.fields}>
          {thresholds.slice(0, 6).map(([k, title, min, max]) => (
            <label key={k}>
              {title}
              <input name={k} type="number" min={min} max={max} required defaultValue={s[k]} />
            </label>
          ))}
        </div>
        <p>
          The drop rule uses the minimum failure count and compares confirmation rates with the preceding 24
          full hours.
        </p>
        <h3>Missing confirmations</h3>
        <p>Count requests that pass their deadline. Both the minimum and the rate must be reached.
          Choosing an app after pairing is optional, so it has a separate rate.
          These alerts use the escalation delay and never trigger a device restart.</p>
        <div className={css.fields}>
          {thresholds.slice(6).map(([k, title, min, max]) => (
            <label key={k}>
              {title}
              <input name={k} type="number" min={min} max={max} required defaultValue={s[k]} />
            </label>
          ))}
        </div>
        <h3>Hotel reporting</h3>
        <div className={css.fields}>
          <label>
            No report for (minutes)
            <input
              name="silenceMinutes"
              type="number"
              min={0}
              max={1440}
              required
              defaultValue={s.silenceMinutes}
            />
          </label>
          <p>
            Choose 3–1,440 minutes or 0 to turn this alert off. Monitoring starts after the first report. Two
            fresh reports confirm recovery.
          </p>
        </div>
      </fieldset>
      <fieldset hidden={tab !== 1} data-step="1">
        <h3>Escalate an unacknowledged issue</h3>
        <div className={css.fields}>
          <label>
            After (minutes)
            <input
              name="delay"
              type="number"
              min="1"
              max="1440"
              placeholder={"Fleet, " + d.fleet.delay}
              defaultValue={s.delay ?? ""}
            />
          </label>
          <label>
            Immediately at or below (%)
            <input
              name="urgent"
              type="number"
              min="0"
              max="100"
              placeholder={"Fleet, " + d.fleet.urgent}
              defaultValue={s.urgent ?? ""}
            />
          </label>
        </div>
        <p>
          Use the confirmation rate for immediate escalation. Leave either value blank to follow the fleet
          rule.
        </p>
        <label>
          Alert email
          <select value={mode} onChange={(e) => route(e.target.value)}>
            <option value="inherit">Fleet recipients, {d.fleet.email}</option>
            <option value="off">Dashboard only</option>
            <option value="hotel">Hotel recipients, opening and escalation</option>
          </select>
        </label>
        <div hidden={mode !== "hotel"}>
          <p>
            Hotel routing overrides fleet email preferences. Enter up to ten addresses per field, separated by
            commas.
          </p>
          <div className={css.fields}>
            {address("Primary team", "primary", s.primary, mode === "hotel")}
            {address("Escalation team", "escalation", s.escalation, mode === "hotel")}
          </div>
          <h3>Service teams</h3>
          <p>
            Optional teams replace the primary team for their service. Escalations always go to the escalation
            team.
          </p>
          <div className={css.fields}>
            {Object.entries(teams).map(([k, label]) => address(label + " team", k, s.teams[k]))}
          </div>
        </div>
      </fieldset>
      <fieldset hidden={tab !== 2} data-step="2">
        <div className={css.fields}>
          <label>
            Report frequency
            <select
              value={freq}
              onChange={(e) => {
                schedule(e.target.value);
                show("");
              }}
            >
              <option value="off">Off</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
            </select>
          </label>
          <label hidden={freq !== "weekly"}>
            Day
            <select name="weekday" defaultValue={s.report.weekday}>
              {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((v, i) => (
                <option key={v} value={i + 1}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            Hotel time
            <input type="time" name="time" required defaultValue={s.report.time} />
          </label>
          <label>
            Hotel time zone
            <input name="zone" required list="guest-zones" defaultValue={s.report.zone} />
          </label>
          <datalist id="guest-zones">
            {["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])].map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </div>
        {address("Report recipients", "recipients", s.report.recipients, freq !== "off")}
        <p>
          Reports cover the last {freq === "weekly" ? 168 : 24} complete hours. Scheduled reports use live
          data only and are independent of alert emails.
        </p>
        {d.nextReport && (
          <p>
            Saved schedule, Next run {when(d.nextReport, s.report.zone)} {s.report.zone}
          </p>
        )}
        <button type="button" className="fl-btn" disabled={busy} onClick={previewReport}>
          Preview report
        </button>
        {preview && <pre className={css.preview}>{preview}</pre>}
      </fieldset>
      <fieldset hidden={tab !== 3}>
        <h3>Latest deliveries</h3>
        <p>
          Times in {s.report.zone}. Each entry represents one recipient. Accepted means the mail server took
          the message.
        </p>
        {!d.recent.length && <p>No deliveries recorded yet.</p>}
        {d.recent.map((item, i) => (
          <div className={css.log} key={i}>
            <span>{when(item.updated, s.report.zone)}</span>
            <strong>{item.kind}</strong>
            <span>
              {item.state}, {item.attempts} {item.attempts === 1 ? "attempt" : "attempts"}
            </span>
          </div>
        ))}
      </fieldset>
      <footer>
        {error ? (
          <span role="alert">{error}</span>
        ) : (
          <span role="status">
            {note || "Saving replaces this hotel's rules and cancels pending hotel emails."}
          </span>
        )}
        <button
          type="button"
          className="fl-btn"
          disabled={busy}
          onClick={() => {
            set(undefined);
            say("");
            show("");
            fail("");
            reload((v) => v + 1);
          }}
        >
          Reload
        </button>
        <button type="submit" className={css.save} disabled={busy}>
          Save settings
        </button>
      </footer>
    </form>
  );
}

export function HotelGuestSettings({
  initial,
  close,
  onSave,
}: {
  initial: string;
  close: () => void;
  onSave: () => void;
}) {
  const { token } = useCmsAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, pick] = useState(initial),
    [q, query] = useState(""),
    [hotels, list] = useState<{ id: string; name: string; region: string; revoked: boolean }[]>([]),
    [status, set] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (id || !token) return;
    let stopped = false;
    const timer = setTimeout(
      () =>
        api<{ rows: typeof hotels }>(token, "/api/fleet/hotels?q=" + encodeURIComponent(q))
          .then((v) => {
            if (!stopped) {
              const rows = v.rows.filter((r) => !r.revoked);
              list(rows);
              set(rows.length ? "" : "No enrolled hotels match.");
            }
          })
          .catch((e) => {
            if (!stopped) set(msg(e));
          }),
      200,
    );
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, q, token]);
  return (
    <dialog ref={dialog} className={css.panel} aria-label="Hotel alerts and reports" onCancel={close}>
      <header>
        {id && (
          <button type="button" className="fl-link" aria-label="Choose hotel" onClick={() => pick("")}>
            <ArrowLeft size={18} />
          </button>
        )}
        <h2>Alerts & reports</h2>
        <button type="button" className="fl-btn" aria-label="Close settings" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {id ? (
        <Editor key={id} id={id} onSave={onSave} />
      ) : (
        <div className={css.search}>
          <label>
            Find a hotel
            <input
              placeholder="Search by name or ID"
              maxLength={100}
              value={q}
              onChange={(e) => {
                list([]);
                set("");
                query(e.target.value);
              }}
            />
          </label>
          {status && <p>{status}</p>}
          {hotels.map((h) => (
            <button className="fl-btn" key={h.id} onClick={() => pick(h.id)}>
              {h.name}, {h.region}, {h.id}
            </button>
          ))}
        </div>
      )}
    </dialog>
  );
}
