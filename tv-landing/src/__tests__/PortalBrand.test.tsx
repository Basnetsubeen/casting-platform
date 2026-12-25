import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PortalView } from "../views/PortalView";

const config = {
  hotelName: "Hotel Lumen", logoAssetId: null, backgroundAssetId: null, brandColor: "#1f6f5c", font: "system", welcomeText: "", termsText: "Be nice.", termsButton: "Connect for free", codeButton: "Connect",
  methodTerms: false, methodCode: false, methodRoom: false, layout: "card", theme: "light", showSpeed: true, freeNote: "", codeHeading: "", codeHint: "", onlineText: "", welcomeCast: false, welcomeMenus: false, welcomePages: false,
  freePlan: { name: "Free", durationMinutes: 60 }, brand: true,
};
const online = { online: true, planName: "Fast", expiresAt: new Date(Date.now() + 7200_000).toISOString() };
/** `configs` is what the hotel answers each time the page asks. */
function serve(configs: object[], posts: Record<string, [number, object]>) {
  const sent: [string, unknown][] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(String(url), "http://x").pathname;
    if (init?.method === "POST") sent.push([path, init.body ? JSON.parse(String(init.body)) : undefined]);
    const [status, body] = path === "/api/portal/config" ? [200, configs.length > 1 ? configs.shift()! : configs[0]] : posts[path] ?? [200, { online: false }];
    return new Response(JSON.stringify(body), { status });
  }));
  return sent;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

it("takes the guest to the brand's page by itself", async () => {
  const sent = serve([config], { "/api/portal/brand/start": [200, { url: "https://stay.example.com/?nonce=n" }] }), go = vi.fn();
  render(<PortalView go={go} />);
  await waitFor(() => expect(go).toHaveBeenCalledWith("https://stay.example.com/?nonce=n"));
  expect(sent).toEqual([["/api/portal/brand/start", { back: window.location.origin }]]);
});

it("connects the guest who comes back, and clears the answer from the address", async () => {
  window.history.replaceState(null, "", "/?view=portal&nonce=n1&plan=p1&exp=1893456000&sig=abc");
  const sent = serve([config], { "/api/portal/brand": [200, online] }), go = vi.fn();
  render(<PortalView go={go} />);
  expect(await screen.findByText("You're online")).toBeTruthy();
  expect(sent).toEqual([["/api/portal/brand", { nonce: "n1", plan: "p1", exp: "1893456000", sig: "abc" }]]);
  expect(window.location.search).toBe("?view=portal");
  expect(go).not.toHaveBeenCalled();
});

it("says why an answer was refused and lets the guest start again, without going round in circles", async () => {
  window.history.replaceState(null, "", "/?view=portal&nonce=n1&exp=1&sig=abc");
  serve([config], { "/api/portal/brand": [400, { message: "That sign-in is no longer valid. Try again." }], "/api/portal/brand/start": [200, { url: "https://stay.example.com/" }] });
  const go = vi.fn();
  render(<PortalView go={go} />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/no longer valid/);
  expect(go).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Continue to sign in" }));
  await waitFor(() => expect(go).toHaveBeenCalledOnce());
});

it("shows the hotel's own way in when the brand's page has just stopped", async () => {
  serve([config, { ...config, brand: false, methodTerms: true }], { "/api/portal/brand/start": [409, { message: "Sign in on this page instead." }] });
  render(<PortalView go={vi.fn()} />);
  expect(await screen.findByRole("button", { name: "Connect for free" })).toBeTruthy();
});
