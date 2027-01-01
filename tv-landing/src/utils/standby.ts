import { roomFetch } from "../guest/roomTv";

// Samsung's RemotePower API: powerOff() puts the TV into standby, or switches it off when Virtual Standby is off. It throws when refused.
// https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/remotepower-api.html?device=htv
// It needs the partner privilege http://developer.samsung.com/privilege/systemcontrol. LG documents no such call in public, so LG TVs stay on.
type Webapis = { remotepower?: { powerOff?: () => void } };
const remote = () => (window as unknown as { webapis?: Webapis }).webapis?.remotepower;
export const canSleep = () => typeof remote()?.powerOff === "function";

/** Samsung TVs answer this address themselves. */
export function loadWebapis() {
  if (!/Tizen/.test(navigator.userAgent) || "webapis" in window) return;
  const script = document.createElement("script");
  script.src = "$WEBAPIS/webapis/webapis.js";
  document.head.append(script);
}

let last = "";
export async function sleep(id: string) {
  if (id === last) return;
  last = id;
  const say = (ok: boolean) => roomFetch("/api/tv/room/standby", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ok }), keepalive: true }).catch(() => {});
  try { remote()!.powerOff!(); } catch { return void await say(false); }
  await say(true);
}
