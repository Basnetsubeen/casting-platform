const isApple = (ua: string) => /iPhone|iPad|Macintosh/.test(ua), isAndroid = (ua: string) => /Android/.test(ua);
/** The small window phones open by themselves on a new Wi-Fi. It can't install anything. */
export const inSignInWindow = (ua: string) => (/iPhone|iPad/.test(ua) && !/Safari\//.test(ua)) || (/Android/.test(ua) && /; wv\)/.test(ua));

/** Lets this phone join by itself, encrypted, for the rest of the stay. */
export function Passpoint({ apiBase, ua = navigator.userAgent }: { apiBase: string; ua?: string }) {
  const kind = isAndroid(ua) ? "android" : isApple(ua) ? "apple" : null;
  if (!kind) return null;
  return <div className="portal-passpoint">
    {inSignInWindow(ua)
      ? <p className="portal-small">Want this {kind === "apple" ? "device" : "phone"} to connect by itself from now on, encrypted? Open <strong>{location.host}</strong> in {kind === "apple" ? "Safari" : "Chrome"}.</p>
      : <>
        <a className="portal-link" href={`${apiBase}/api/portal/passpoint?kind=${kind}`}>Connect by itself next time</a>
        <p className="portal-small">{kind === "apple" ? "Then open Settings and tap Profile Downloaded. It removes itself when your stay ends." : "Your phone asks before it adds the network. It stops working when your stay ends."}</p>
      </>}
  </div>;
}
