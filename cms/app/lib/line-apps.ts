import catalog from "./app-catalog.json";

/** Apps a line rule can name: the ones known by the names they look up. */
export const LINE_APPS = (catalog.apps as { id: string; name: string; group: string; domains?: string[] }[]).flatMap((a) => (a.domains ? [{ ...a, domains: a.domains }] : []));

/** The apps whose every name is listed, and the names left over. */
export function appsIn(sites: string[]) {
  const has = new Set(sites), apps = LINE_APPS.filter((a) => a.domains.every((d) => has.has(d)));
  for (const d of apps.flatMap((a) => a.domains)) has.delete(d);
  return { apps, rest: [...has] };
}
export function withApp(sites: string[], id: string, on: boolean) {
  const names = LINE_APPS.find((a) => a.id === id)!.domains;
  return on ? [...new Set([...sites, ...names])] : sites.filter((s) => !names.includes(s));
}
export function namesText(sites: string[]) {
  const { apps, rest } = appsIn(sites), all = [...apps.map((a) => a.name), ...rest];
  return all.length > 2 ? `${all[0]} and ${all.length - 1} more` : all.join(", ");
}
