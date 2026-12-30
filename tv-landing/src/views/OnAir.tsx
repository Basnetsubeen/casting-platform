import { t } from "../i18n";
import { API_BASE } from "../utils/apiBase";
import { fetchWithTimeout } from "../utils/fetchWithTimeout";
import { useLiveData } from "../utils/useLiveData";

type Feature = { channelId: string; number: number; name: string; title: string; startsAt: string; endsAt: string; next: string | null };

// Only mounted while Live TV is highlighted. No watch ticket or video decoder is needed.
export function OnAir({ room, hls, now, fallback, href }: {
  room: string; hls: boolean; now: number; fallback: string; href: string;
}) {
  const path = "/api/iptv/" + (hls ? "hls/" : "") + "guide?spotlight=1&room=" + encodeURIComponent(room);
  const guide = useLiveData(async () => {
    const res = await fetchWithTimeout(API_BASE + path, { cache: "no-store" }, 6000);
    if (!res.ok) throw Error();
    return (await res.json()) as Feature | null;
  }, 60_000, [path], item => item?.endsAt ? Date.parse(item.endsAt) - Date.now() + 1000 : null);
  const item = guide.data;
  if (!item || guide.failing || !(Date.parse(item.startsAt) <= now && now < Date.parse(item.endsAt)))
    return <>{fallback}</>;
  const progress = (now - Date.parse(item.startsAt)) / (Date.parse(item.endsAt) - Date.parse(item.startsAt));
  return <span className="vista-live">
    <strong>{t("Now")} · {item.number} {item.name}</strong>
    <em>{item.title}</em>
    <i aria-hidden><i style={{ width: progress * 100 + "%" }} /></i>
    {item.next && <small>{t("Next")} · {item.next}</small>}
    {item.channelId && <a className="vista-tune" href={href + "&watch=" + encodeURIComponent(item.channelId) +
      "&starts=" + encodeURIComponent(item.startsAt)}>↑ {t("Watch now")}</a>}
  </span>;
}
