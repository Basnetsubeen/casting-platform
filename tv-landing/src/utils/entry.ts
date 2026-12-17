/** Which top-level page a URL opens, and whether it runs on a guest's phone (index.html fixes the viewport at 1920 for TVs). */
export function entryFor(search: string): { page: "portal" | "live" | "app"; phoneViewport: boolean } {
  const params = new URLSearchParams(search);
  const view = params.get("view");
  // Same test as App's wantsPair.
  const isPair = params.get("pair") === "1" || params.get("pair") === "true" || Boolean(params.get("code"));
  const page = view === "portal" ? "portal" : view === "live" ? "live" : "app";
  return { page, phoneViewport: page !== "app" || isPair };
}
