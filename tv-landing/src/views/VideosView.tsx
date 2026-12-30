import { t } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { PublicPlaylist } from "../types/tvHome";
import { isBack, mediaUrl, stopMedia } from "../utils/mediaUrl";
import { TileFrame, type TileViewProps } from "../components/TileFrame";

type Pos = [row: number, col: number];

export function VideosView(p: TileViewProps) {
  const lists = (p.tile.items as PublicPlaylist[]).filter((l) => l.items.length > 0);
  const [focus, setFocus] = useState<Pos>([0, 0]);
  const [opened, setOpen] = useState<Pos | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  // A refresh can shrink the published lists under the player: if its video is gone, close it.
  const playing = opened && lists[opened[0]]?.items[opened[1]];
  const open = playing ? opened : null;

  // Remotes send arrow keys; keep DOM focus on the card the guest is on.
  useEffect(() => {
    if (!open) grid.current?.querySelector<HTMLElement>(`[data-pos="${focus.join("-")}"]`)?.focus();
  }, [focus, open]);

  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    const v = video.current;
    return () => stopMedia(v);
  }, [isOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const v = video.current;
      if (open && v) {
        if (e.key === "Enter") void (v.paused ? v.play() : v.pause());
        else if (e.key === "ArrowLeft") v.currentTime = Math.max(0, v.currentTime - 10);
        else if (e.key === "ArrowRight") v.currentTime += 10;
        else if (isBack(e.key)) setOpen(null);
        else return;
      } else if (lists.length) {
        const [r, c] = focus;
        const row = (n: number) => Math.min(Math.max(n, 0), lists.length - 1);
        const col = (r2: number, n: number) => Math.min(Math.max(n, 0), (lists[r2]?.items.length ?? 1) - 1);
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          const r2 = row(r + (e.key === "ArrowUp" ? -1 : 1));
          setFocus([r2, col(r2, c)]);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") setFocus([r, col(r, c + (e.key === "ArrowLeft" ? -1 : 1))]);
        else if (e.key === "Enter") setOpen(focus);
        else return;
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const next = () => {
    if (!open) return;
    const [r, c] = open;
    // Last video of the playlist: back to the grid.
    setOpen(c + 1 < (lists[r]?.items.length ?? 0) ? [r, c + 1] : null);
  };

  return (
    <TileFrame {...p}>
      {lists.length === 0 ? <p className="tv-sub-empty">{t("No videos to show yet.")}</p> : (
        <div className="tv-media-rows" ref={grid}>
          {lists.map((l, r) => (
            <section key={l.id} className="tv-media-row" aria-label={l.name}>
              <h2>{l.name}</h2>
              <div className="tv-media-cards">
                {l.items.map((m, c) => (
                  <button key={m.id} type="button" className="tv-media-card" data-pos={`${r}-${c}`} tabIndex={focus[0] === r && focus[1] === c ? 0 : -1} onClick={() => { setFocus([r, c]); setOpen([r, c]); }}>
                    {m.posterUrl ? <img src={mediaUrl(m.posterUrl)} alt="" loading="lazy" /> : null}
                    <span>{m.title}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {playing && (
        <video ref={video} className="tv-player" src={mediaUrl(playing.url)} preload="metadata" autoPlay onEnded={next} aria-label={playing.title} />
      )}
    </TileFrame>
  );
}
