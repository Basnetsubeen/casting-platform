"use client";

import { useEffect, useState } from "react";
import { Moon, Sun, RotateCcw, Pause, Play } from "lucide-react";
import TvPreview from "./TvPreview";
import type { PreviewHome, ThemeJson, TileType } from "./types";
import styles from "./scene.module.css";
import { clock } from "../../lib/local-time";

const sample: TileType[] = ["cast", "wifi", "services", "weather", "videos", "music", "iptv"];
const labels = ["Cast", "Wi-Fi", "Concierge", "Weather & flights", "Videos", "Music", "Live TV"];
const time = (hour: number) => clock(hour * 60);

export default function SceneEditor({
  draft,
  set,
}: {
  draft: ThemeJson;
  set: (p: Partial<ThemeJson>) => void;
}) {
  const [hour, setHour] = useState(9);
  const [playing, play] = useState(false);
  useEffect(() => {
    if (!playing) return;
    // Step through one local day. Only the preview iframe receives this hour.
    const timer = window.setTimeout(() => {
      if (hour === 23) play(false);
      else setHour(hour + 1);
    }, 750);
    return () => window.clearTimeout(timer);
  }, [playing, hour]);
  const [take, replay] = useState(0);
  const { dayStart = 6, duskStart = 18, scene = "auto", motion = true, idleSeconds = 0 } = draft;
  const day = hour >= dayStart && hour < duskStart;
  const preview: PreviewHome = {
    theme: { ...draft, idleSeconds: 0 },
    themeHasDraft: false,
    className: "Preview",
    showClock: true,
    showWeather: true,
    showWelcome: true,
    liveTv: "off",
    announcements: [],
    tiles: sample.map((icon, i) => ({
      id: String(i),
      icon: icon === "iptv" ? "tv" : icon,
      type: icon,
      label: labels[i],
      highlight: i === 0,
      items: [],
    })),
  };
  return (
    <section className={styles.studio} aria-label="TV scenes">
      <div className={styles.head}>
        <h3>Scenes &amp; motion</h3>
        <div className={styles.tools}>
          <button
            type="button"
            onClick={() => {
              if (!playing) setHour(0);
              play(!playing);
            }}
          >
            {playing ? (
              <>
                <Pause size={15} /> Stop preview
              </>
            ) : (
              <>
                <Play size={15} /> Play a day
              </>
            )}
          </button>
          <button
            type="button"
            disabled={!motion}
            onClick={() => {
              play(false);
              replay((n) => n + 1);
            }}
          >
            <RotateCcw size={15} /> Replay entrance
          </button>
        </div>
      </div>
      <div className={styles.screen}>
        <TvPreview key={take} home={preview} hour={hour} />
      </div>
      <div className={styles.timeline}>
        <output>{time(hour)}</output>
        <Moon size={17} />
        <input
          aria-label="Preview hour"
          type="range"
          min={0}
          max={23}
          value={hour}
          onChange={(e) => {
            play(false);
            setHour(Number(e.target.value));
          }}
          aria-valuetext={time(hour)}
        />
        {day ? <Sun size={17} /> : <Moon size={17} />}
      </div>
      <small>
        Play a day in 18 seconds or drag to any hour. Tiles are examples. The schedule follows each TV’s local
        clock.
      </small>
      <div className={styles.fields}>
        <label>
          Backdrop
          <select value={scene} onChange={(e) => set({ scene: e.target.value as ThemeJson["scene"] })}>
            <option value="auto">Scheduled, {day ? "Daylight" : "Dusk"}</option>
            <option value="day">Daylight</option>
            <option value="dusk">Dusk</option>
            <option value="plain">Theme colours</option>
          </select>
        </label>
        {scene === "auto" && (
          <>
            <label>
              Daylight starts
              <select value={dayStart} onChange={(e) => set({ dayStart: +e.target.value })}>
                {Array.from({ length: duskStart }, (_, i) => (
                  <option key={i} value={i}>
                    {time(i)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Dusk starts
              <select value={duskStart} onChange={(e) => set({ duskStart: +e.target.value })}>
                {Array.from({ length: 23 - dayStart }, (_, i) => i + dayStart + 1).map((i) => (
                  <option key={i} value={i}>
                    {time(i)}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      <label className={styles.motion}>
        <input type="checkbox" checked={motion} onChange={(e) => set({ motion: e.target.checked })} /> Animate
        entrances and remote focus
      </label>
      <div className={styles.fields}>
        <label>
          When inactive
          <select
            disabled={!motion}
            value={idleSeconds}
            onChange={(e) => set({ idleSeconds: +e.target.value as ThemeJson["idleSeconds"] })}
          >
            <option value={0}>Keep home visible</option>
            {[30, 60, 120, 300].map((v) => (
              <option key={v} value={v}>
                After {v === 30 ? "30 seconds" : v === 60 ? "1 minute" : v / 60 + " minutes"}
              </option>
            ))}
          </select>
        </label>
        {idleSeconds > 0 && (
          <label>
            Show full screen
            <select
              disabled={!motion}
              value={draft.idleClock ? "clock" : "media"}
              onChange={(e) => set({ idleClock: e.target.value === "clock" })}
            >
              <option value="media">Hotel media</option>
              <option value="clock">Ambient clock</option>
            </select>
          </label>
        )}
      </div>
      <small>
        Any key returns to home. Announcements and reduced motion disable automatic playback. If media is
        missing, the clock appears when enabled for the class.
      </small>
    </section>
  );
}
