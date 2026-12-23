import { useEffect, useRef, useState } from "react";
import "./hotelWebsite.css";

/** Time to read the page first. It also gives the gateway a moment to let a new Wi-Fi guest through. */
const OPEN_AFTER_MS = 8000;

/** Sends the guest on to the hotel's own website, once, unless they choose to stay. */
export function HotelWebsite({ url, auto, button, stay }: { url?: string | null; auto: boolean; button: string; stay: string }) {
  const link = useRef<HTMLAnchorElement>(null);
  const [done, setDone] = useState(false);
  const safe = !!url && /^https:\/\//i.test(url);
  const opening = safe && auto && !done;

  useEffect(() => {
    if (!opening) return;
    const timer = window.setTimeout(() => link.current?.click(), OPEN_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [opening]);

  if (!safe) return null;
  return (
    <div className="hotel-website">
      {opening && <p role="status">The hotel website opens in a few seconds.</p>}
      <a ref={link} className={button} href={url} rel="noreferrer" onClick={() => setDone(true)}>Open hotel website</a>
      {opening && <button type="button" className={stay} onClick={() => setDone(true)}>Stay on this page</button>}
    </div>
  );
}
