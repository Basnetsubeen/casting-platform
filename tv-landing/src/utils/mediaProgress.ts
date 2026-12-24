// A moving audio clock can mask a stalled picture. Use a positive counter
// only when the browser exposes one for a real video track.
function frames(v: HTMLVideoElement): number | undefined {
  if (!v.videoWidth) return;
  try {
    const q = v.getVideoPlaybackQuality?.();
    const count = q ? q.totalVideoFrames - q.droppedVideoFrames
      : (v as HTMLVideoElement & { webkitDecodedFrameCount?: number }).webkitDecodedFrameCount;
    return count && count > 0 && Number.isFinite(count) ? count : undefined;
  } catch { return; }
}

/** Sample once per second. Radio and older TVs use the media clock alone. */
export function mediaProgress(v: HTMLVideoElement, allowPause: () => boolean) {
  let last = v.currentTime;
  let picture = frames(v);
  let clockTicks = 0;
  let imageTicks = 0;
  return () => {
    const now = v.currentTime;
    const current = frames(v);
    const idle = document.hidden || v.seeking || (allowPause() && v.paused);
    clockTicks = !idle && now === last ? clockTicks + 1 : 0;
    imageTicks = !idle && current !== undefined && current === picture ? imageTicks + 1 : 0;
    last = now;
    picture = current;
    if (idle) return "idle";
    if (clockTicks >= 10 || imageTicks >= 10) return "stalled";
    return clockTicks || imageTicks ? "waiting" : "moving";
  };
}
