import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { SITE_RIGHTS, SITE_ROLES, type PublicUser, type SiteRight } from "../lib/permissions";
import { Picker } from "./ViewerAccess";

type Hotel = { id: string; name: string; region: string };
export type SiteChoice = { hotels: string[]; rights: SiteRight[] };

export const initialSite = (user?: PublicUser): SiteChoice =>
  ({ hotels: user?.fleetHotels ?? [], rights: user?.siteRights ?? ["site.devices.view"] });
export const siteBody = (value: SiteChoice) => ({ siteAccess: value });

/** Site staff: which hotels they work at and what they may do there. Each hotel can narrow it further. */
export function SiteStaffAccess({ token, value, change }: { token: string; value: SiteChoice; change: (next: SiteChoice) => void }) {
  const [hotels, setHotels] = useState<Hotel[]>();
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setError(false);
    api<Hotel[]>(token, "/api/fleet/hotel-names").then(rows => { if (current) setHotels(rows); })
      .catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [token, attempt]);
  const names = new Map(hotels?.map(h => [h.id, h.name + " · " + h.region]));
  const toggle = (right: SiteRight, on: boolean) =>
    change({ ...value, rights: SITE_RIGHTS.map(([r]) => r).filter(r => r === right ? on : value.rights.includes(r)) });
  return <section className="fa-scope" aria-label="Site access">
    {error && <div role="alert">Couldn’t load hotels. <button type="button" className="fl-link"
      onClick={() => retry(n => n + 1)}>Retry</button></div>}
    <Picker label="Hotel" options={hotels?.map(h => h.id) ?? []} selected={value.hotels} max={20}
      display={names} change={hotels => change({ ...value, hotels })} />
    {!value.hotels.length && <small>Choose at least one hotel. They see nothing about any other hotel.</small>}
    <fieldset className="fa-rights">
      <legend>What they can do</legend>
      <label className="fa-role">Role <select value={SITE_ROLES.find(([, r]) => r.join() === value.rights.join())?.[0] ?? ""}
        onChange={e => { const role = SITE_ROLES.find(([n]) => n === e.target.value); if (role) change({ ...value, rights: role[1] }); }}>
        <option value="" disabled>Custom</option>
        {SITE_ROLES.map(([name]) => <option key={name}>{name}</option>)}
      </select></label>
      {SITE_RIGHTS.map(([right, label]) => <label key={right}>
        <input type="checkbox" checked={value.rights.includes(right)} onChange={e => toggle(right, e.target.checked)} />
        {label}
      </label>)}
    </fieldset>
    <small>A hotel can turn any of these off for its own staff in its hotel page.</small>
  </section>;
}
