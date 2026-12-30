import { useState } from "react";
import { t } from "./language";
import { Sunrise, BookOpen, Clapperboard, MoonStar, Check, AlertCircle, LoaderCircle } from "lucide-react";
import type { Hardware } from "./Stay";

export const routines = {
  morning: { name: "Rise & shine", icon: Sunrise, scene: "Bright", curtain: "open", privacy: false },
  focus: { name: "Deep focus", icon: BookOpen, scene: "Reading", tv: false, privacy: true },
  movie: { name: "Movie night", icon: Clapperboard, scene: "Cinema", curtain: "close", tv: true },
  night: { name: "Wind down", icon: MoonStar, scene: "Sleep", curtain: "close", tv: false, privacy: true },
} as const;
export type Slot = keyof typeof routines;
export const slots = Object.keys(routines) as Slot[];
type Settings = {
  scene?: string;
  temperature?: number;
  curtain?: "open" | "close";
  tv?: boolean;
  privacy?: boolean;
};
export type Saved = Partial<Record<Slot, Settings>>;

type Props = {
  slot: Slot;
  hardware: Hardware | null;
  saved: Saved;
  busy: boolean;
  send: (command: object, message?: string) => Promise<boolean>;
  runStep: (cmd: object) => Promise<void>;
  finish: () => Promise<void>;
  running: boolean;
  setRunning: (v: boolean) => void;
};
const labels = {
  scene: "Light scene",
  temperature: "Temperature",
  curtain: "Curtain",
  tv: "Television",
  privacy: "Do not disturb",
};
type Field = keyof Settings;
const fields = Object.keys(labels) as Field[];
function command(key: Field, value: NonNullable<Settings[Field]>) {
  switch (key) {
    case "scene":
      return { type: "scene", name: value };
    case "curtain":
      return { type: "shade", name: "Curtain", action: value };
    case "tv":
      return { type: "tv", action: value ? "turn_on" : "turn_off" };
    default:
      return { type: key, value };
  }
}
function display(value: string | boolean | number) {
  if (typeof value === "boolean") return value ? t("On") : t("Off");
  if (typeof value === "number") return value.toFixed(1) + " °C";
  return t(value.charAt(0).toUpperCase() + value.slice(1));
}

export function RoutineEditor({
  slot,
  hardware: hw,
  saved,
  busy,
  send,
  runStep,
  finish,
  running,
  setRunning,
}: Props) {
  const preset = routines[slot];
  const choices: Record<Field, (string | boolean | number)[]> = {
    scene: hw?.scenes.filter((s) => s.state).map((s) => s.name) ?? [],
    temperature: hw?.climate ? Array.from({ length: 17 }, (_, i) => 18 + i / 2) : [],
    curtain: hw?.shades.some((s) => s.name === "Curtain" && s.state) ? ["open", "close"] : [],
    tv: hw?.tv ? [true, false] : [],
    privacy: [true, false],
  };
  function initial() {
    const defaults: Settings = preset;
    return Object.fromEntries(
      fields.filter((k) => choices[k].some((v) => v === defaults[k])).map((k) => [k, defaults[k]]),
    ) as Settings;
  }
  const [settings, edit] = useState<Settings>(() => saved[slot] ?? initial());
  const [result, report] = useState<Partial<Record<Field, string>>>({});
  const selected = fields.filter((k) => settings[k] !== undefined);
  const unavailable = (k: Field) => settings[k] !== undefined && !choices[k].some((v) => v === settings[k]);
  const valid = !!selected.length && !selected.some(unavailable);
  const locked = running || busy;
  async function apply() {
    setRunning(true);
    report({});
    try {
      // Each command is re-authorised against the original stay. Never queue work for a later guest.
      for (const key of selected) {
        report((r) => ({ ...r, [key]: "Sending" }));
        try {
          await runStep(command(key, settings[key]!));
          report((r) => ({ ...r, [key]: key === "privacy" ? "Updated" : "Sent" }));
        } catch {
          report((r) => ({ ...r, [key]: "Unconfirmed" }));
          break;
        }
      }
    } finally {
      await finish();
      setRunning(false);
    }
  }
  const failed = Object.values(result).includes("Unconfirmed");
  return (
    <>
      <p>{t("Choose what changes together. Saved settings clear at checkout.")}</p>
      {fields.map((k) => (
        <label key={k} className="routine-field">
          <span>
            {t(labels[k])}
            {result[k] && (
              <small className="result">
                {result[k] === "Sending" ? (
                  <LoaderCircle />
                ) : result[k] === "Unconfirmed" ? (
                  <AlertCircle />
                ) : (
                  <Check />
                )}
                {t(result[k]!)}
              </small>
            )}
          </span>
          <select
            aria-label={t(labels[k])}
            disabled={locked || (!choices[k].length && !unavailable(k))}
            value={settings[k] === undefined ? "" : String(settings[k])}
            onChange={(e) => {
              const choice = choices[k].find((v) => String(v) === e.target.value);
              edit({ ...settings, [k]: choice });
              report({});
            }}
          >
            <option value="">{choices[k].length || unavailable(k) ? t("No change") : t("Unavailable")}</option>
            {unavailable(k) && (
              <option disabled value={String(settings[k])}>
                {t("Offline")} · {display(settings[k]!)}
              </option>
            )}
            {choices[k].map((v) => (
              <option key={String(v)} value={String(v)}>
                {display(v)}
              </option>
            ))}
          </select>
        </label>
      ))}
      {failed && <p role="alert">{t("Stopped at the first unconfirmed change. Check the room before retrying.")}</p>}
      {!valid && <p>{t("Choose an available setting and clear any offline choices.")}</p>}
      {valid && !running && !failed && Object.keys(result).length > 0 && (
        <p role="status">{t("Routine sent. Check the room view for updated device states.")}</p>
      )}
      <button className="primary" disabled={locked || !valid} onClick={apply}>
        {running ? t("Running…") : t("Run routine")}
      </button>
      <button
        disabled={locked || !valid}
        onClick={() => send({ type: "routine", slot, settings }, t("Saved for this stay"))}
      >
        {t("Save for my stay")}
      </button>
      {saved[slot] && (
        <button
          disabled={locked}
          onClick={async () => {
            if (await send({ type: "routine", slot, settings: null }, t("Original settings restored"))) {
              edit(initial());
              report({});
            }
          }}
        >
          {t("Restore defaults")}
        </button>
      )}
    </>
  );
}
