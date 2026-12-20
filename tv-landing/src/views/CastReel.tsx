import { useEffect, useRef, useState } from "react";
import type { LandingPageData } from "../types/landing";
import { mediaUrl } from "../utils/mediaUrl";

type Program = NonNullable<LandingPageData["castProgram"]>;
export function CastReel({
  program,
  paused,
  reduced,
  fallback,
}: {
  program: Program;
  paused: boolean;
  reduced: boolean;
  fallback?: string;
}) {
  const [step, advance] = useState(0);
  const [failed, skip] = useState<number[]>([]);
  const video = useRef<HTMLVideoElement>(null);
  const [visible, show] = useState(!document.hidden);
  const items = program.slides.filter(
    (s, i) =>
      !failed.includes(i) &&
      (!reduced || s.type === "IMAGE") &&
      (/^https:\/\//i.test(s.url) || /^\/media\/files\/[a-zA-Z0-9_-]+$/.test(s.url)),
  );
  const current = items[step % items.length];
  const index = program.slides.indexOf(current);
  const playing = visible && !paused && !reduced;
  const src = current && mediaUrl(current.url);
  useEffect(() => {
    const sync = () => show(!document.hidden);
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  useEffect(() => {
    const el = video.current;
    if (!playing) {
      el?.pause();
      return;
    }
    let cancelled = false;
    if (el)
      el.play()?.catch(() => {
        if (!cancelled) skip((old) => old.concat(index));
      });
    return () => {
      cancelled = true;
    };
  }, [playing, src, index, step]);
  useEffect(() => {
    if (!playing || !current || (items.length === 1 && current.type === "IMAGE")) return;
    const timer = setTimeout(() => advance(step + 1), 1000 * current.seconds);
    return () => clearTimeout(timer);
  }, [playing, step, src, current?.seconds, items.length]);
  const onError = () => skip((old) => (old.includes(index) ? old : old.concat(index)));
  if (!current) return fallback ? <img className="cast-photo" alt="" src={mediaUrl(fallback)} /> : null;
  return (
    <div className={"cast-reel " + program.format} aria-hidden="true">
      {current.type === "VIDEO" ? (
        <video
          key={step + ":" + src}
          ref={video}
          muted
          playsInline
          disablePictureInPicture
          src={src}
          onEnded={() => advance(step + 1)}
          onError={onError}
        />
      ) : (
        <img key={src} alt="" src={src} referrerPolicy="no-referrer" onError={onError} />
      )}
      {items.length > 1 && (
        <span>
          {1 + (step % items.length)} / {items.length}
        </span>
      )}
    </div>
  );
}
