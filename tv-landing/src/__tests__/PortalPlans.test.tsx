import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PortalView } from "../views/PortalView";

const config = {
  hotelName: "Hotel Lumen", logoAssetId: null, backgroundAssetId: null, brandColor: "#1f6f5c", font: "system", welcomeText: "Welcome", termsText: "Be nice.", termsButton: "Connect for free",
  codeButton: "Connect", methodTerms: false, methodCode: false, methodRoom: true, primaryMethod: "room", layout: "card", theme: "light", showSpeed: true, freeNote: "", codeHeading: "", codeHint: "", onlineText: "Enjoy",
  currency: "USD", language: "en", welcomeCast: false, welcomeMenus: false, welcomePages: false, freePlan: null,
  plans: [
    { id: "basic", name: "Basic", description: "Email and browsing", priceCents: 0, durationMinutes: 1440, downKbps: 5000 },
    { id: "fast", name: "Fast", description: "", priceCents: 1550, durationMinutes: 1440, downKbps: 50000 },
  ],
};
const online = { online: true, planName: "Fast", expiresAt: new Date(Date.now() + 7200_000).toISOString() };
type Answer = [status: number, body: object];
/** Answers each call in turn, and keeps what was sent. */
function serve(cfg: object, calls: Record<string, Answer[]>) {
  const sent: [string, unknown][] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(String(url), "http://x").pathname;
    if (init?.method === "POST") sent.push([path, init.body ? JSON.parse(String(init.body)) : undefined]);
    const [status, body] = path === "/api/portal/config" ? [200, cfg] : calls[path]?.shift() ?? [200, path === "/api/portal/status" ? { online: false } : []];
    return new Response(JSON.stringify(body), { status });
  }));
  return sent;
}
const fill = async () => {
  fireEvent.change(await screen.findByLabelText("Room"), { target: { value: "101" } });
  fireEvent.change(screen.getByLabelText("Surname"), { target: { value: "Ada" } });
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("asks for the exact price before anything goes on the room bill", async () => {
  const sent = serve(config, { "/api/portal/signin": [[409, { message: "Fast costs $12.40, added to your room bill.", priceCents: 1240 }], [200, online]] });
  render(<PortalView />);
  await fill();
  fireEvent.click(screen.getByRole("radio", { name: /Fast.*\$15\.50/ }));
  fireEvent.change(screen.getByLabelText("Promotion code"), { target: { value: "SPRING" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect(await screen.findByText("Fast costs $12.40, added to your room bill.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Agree and connect" }));
  expect(await screen.findByText("You're online")).toBeTruthy();
  const first = { method: "room", room: "101", surname: "Ada", planId: "fast", promo: "SPRING" };
  expect(sent).toEqual([["/api/portal/signin", first], ["/api/portal/signin", { ...first, agreedCents: 1240 }]]);
});

it("forgets an agreed price when the guest changes their mind", async () => {
  const sent = serve(config, { "/api/portal/signin": [[409, { message: "Fast costs $15.50.", priceCents: 1550 }], [200, online]] });
  render(<PortalView />);
  await fill();
  fireEvent.click(screen.getByRole("radio", { name: /Fast/ }));
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  fireEvent.click(screen.getByRole("radio", { name: /Basic.*Free/ }));
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await screen.findByText("You're online");
  expect(sent[1][1]).toEqual({ method: "room", room: "101", surname: "Ada", planId: "basic" });
});

it("signs a remembered device back in without a tap", async () => {
  const sent = serve({ ...config, remember: true }, { "/api/portal/return": [[200, online]] });
  render(<PortalView />);
  expect(await screen.findByText("You're online")).toBeTruthy();
  expect(sent.map(([path]) => path)).toEqual(["/api/portal/return"]);
});

it("speaks the guest's language and keeps the hotel's words where nothing is translated", async () => {
  serve({ ...config, translations: { fr: { roomField: "Chambre", surnameField: "Nom", welcomeText: "" }, ar: { roomField: "غرفة" } } }, {});
  render(<PortalView />);
  await screen.findByLabelText("Room");
  fireEvent.change(screen.getByLabelText("Language"), { target: { value: "fr" } });
  expect(screen.getByLabelText("Chambre")).toBeTruthy();
  expect(screen.getByText("Welcome")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Language"), { target: { value: "ar" } });
  expect(screen.getByRole("main").getAttribute("dir")).toBe("rtl");
});

it("shows the hotel's offers once online", async () => {
  serve({ ...config, blocksHeading: "This week", blocks: [{ title: "Spa", text: "Half price", url: "https://example.com/spa", imageAssetId: null }, { title: "Pool", text: "Open late", url: "", imageAssetId: "a1" }] }, { "/api/portal/status": [[200, online]] });
  render(<PortalView />);
  expect((await screen.findByRole("link", { name: /Spa/ })).getAttribute("href")).toBe("https://example.com/spa");
  expect(screen.getByText("This week")).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Pool/ })).toBeNull();
});

it("shows the data used, and why the internet got slower", async () => {
  serve(config, { "/api/portal/status": [[200, { ...online, data: { usedMb: 2100, totalMb: 2000, per: "DAY", slowed: true } }]] });
  render(<PortalView />);
  expect(await screen.findByText("2.1 GB of 2 GB used today")).toBeTruthy();
  expect(screen.getByText("You’re still online, at a lower speed until midnight.")).toBeTruthy();
});
