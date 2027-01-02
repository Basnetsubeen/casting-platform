import { QRCodeSVG } from "qrcode.react";
import { t } from "../i18n";
import type { LandingPageData } from "../types/landing";
import { siteUrl } from "../utils/pairUrl";
import { useLiveData } from "../utils/useLiveData";
import { roomFetch } from "./roomTv";
import { useRoomState } from "./useRoomState";
import "./phone-code.css";

/** The way from the room TV to the guest's own phone (?view=room). Each code works for ten minutes, and the TV asks for the next one in time. */
export function PhoneCode({ landing }: { landing: LandingPageData }) {
  const { state, paired } = useRoomState(), stay = state?.occupied ? state.stay : null;
  const { data } = useLiveData(paired && stay ? async () => {
    const res = await roomFetch("/api/tv/room/phone");
    if (!res.ok) throw Error();
    return await res.json() as { on: boolean; code?: string | null };
  } : null, 60_000, [paired, stay]);
  if (!data?.on || !data.code) return null;
  return (
    <aside className="phone-code">
      {/* After the #, so no web server writes the code in its log. */}
      <QRCodeSVG value={siteUrl(landing, `?view=room#${data.code}`)} size={190} includeMargin level="M" fgColor="#171a21" role="img" aria-label={t("Code for your phone")} />
      <p><strong>{t("Use your own phone")}</strong>{t("Scan to order and to ask for things from your phone.")}</p>
    </aside>
  );
}
