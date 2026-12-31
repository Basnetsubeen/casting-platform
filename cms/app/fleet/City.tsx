import { City3d, useSolid } from "../components/scene/View";
import type { Tower } from "../components/scene/city";

/** The hotels of one page of a list, as towers in their regions. The list below has the same readings. */
export function City({ title, note, measure, hotels, show }: { title: string; note: string; measure: string; hotels: (Tower & { region: string })[]; show: (id: string) => void }) {
  const { solid, lost, button } = useSolid("fl-btn"), regions = new Map<string, string[]>();
  for (const h of hotels) regions.set(h.region, [...(regions.get(h.region) ?? []), h.id]);
  return hotels.length && button ? <section className="fl-panel"><div className="fl-tools"><h2>{title}</h2><p className="fl-note">{note}</p>{button}</div>
    {solid && <City3d open={show} lost={lost} measure={measure} towers={hotels} regions={[...regions].map(([name, ids]) => ({ name, hotels: ids.sort() }))} />}</section> : null;
}
