import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { PublicPlaylist } from "../types/tvHome";
import { mediaUrl, stopMedia } from "../utils/mediaUrl";
import { TileFrame, type TileViewProps } from "../components/TileFrame";

export function MusicView(p: TileViewProps) {
  const lists = (p.tile.items as PublicPlaylist[]).filter((l) => l.items.length > 0);
  // Focus runs over the playlists, then the Shuffle button (index lists.length) once something plays.
  const [focus, setFocus] = useState(0);
  const [picked, setNow] = useState<{ list: number; track: number } | null>(null);
  const [shuffle, setShuffle] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  // A refresh can shrink the published lists under the player: if its list is gone, close it.
  const now = picked && lists[picked.list] ? picked : null;
  const tracks = now ? lists[now.list].items : [];
  const track = now ? tracks[now.track] : null;

  useEffect(() => {
    box.current?.querySelector<HTMLElement>(`[data-i="${focus}"]`)?.focus();
  }, [focus, now !== null]);

  // The <audio> stays mounted while the screen is open; leaving the screen stops it.
  useEffect(() => {
    const a = audio.current;
    return () => stopMedia(a);
  }, []);

  // Dropping src doesn't stop an element that already loaded: stop it when the track vanishes.
  useEffect(() => {
    if (!track) stopMedia(audio.current);
  }, [track]);

  const step = (d: 1 | -1) => {
    if (!now) return;
    const n = tracks.length;
    const random = shuffle && n > 1 && d === 1 ? (now.track + 1 + Math.floor(Math.random() * (n - 1))) % n : null;
    setNow({ list: now.list, track: random ?? (now.track + d + n) % n });
  };

  const enter = (i: number) => {
    if (i === lists.length) setShuffle((s) => !s);
    else if (now?.list === i && audio.current) void (audio.current.paused ? audio.current.play() : audio.current.pause());
    else setNow({ list: i, track: 0 });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const last = now ? lists.length : lists.length - 1;
      if (e.key === "ArrowUp") setFocus(Math.max(focus - 1, 0));
      else if (e.key === "ArrowDown") setFocus(Math.min(focus + 1, last));
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else if (e.key === "Enter" && lists.length) enter(focus);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <TileFrame {...p}>
      {lists.length === 0 ? <p className="tv-sub-empty">{t("No music to show yet.")}</p> : (
        <div className="tv-music" ref={box}>
          <ul className="tv-sub-list" aria-label={p.tile.label}>
            {lists.map((l, i) => (
              <li key={l.id}>
                <button type="button" className="tv-sub-item tv-pick" data-i={i} tabIndex={focus === i ? 0 : -1} aria-current={now?.list === i || undefined} onClick={() => { setFocus(i); enter(i); }}>
                  <h2>{l.name}</h2>
                  <p className="tv-sub-meta">{l.items.length === 1 ? "1 track" : `${l.items.length} tracks`}</p>
                </button>
              </li>
            ))}
          </ul>
          <div className="tv-music-player" hidden={!track}>
            {track && (
              <>
                <p className="tv-sub-meta">{t("Now playing")}</p>
                <p className="tv-music-title">{track.title}</p>
                <button type="button" className="tv-music-shuffle" data-i={lists.length} tabIndex={focus === lists.length ? 0 : -1} aria-pressed={shuffle} onClick={() => { setFocus(lists.length); enter(lists.length); }}>{t("Shuffle")}</button>
              </>
            )}
            <audio ref={audio} src={track ? mediaUrl(track.url) : undefined} preload="metadata" autoPlay onEnded={() => step(1)} />
          </div>
        </div>
      )}
    </TileFrame>
  );
}
