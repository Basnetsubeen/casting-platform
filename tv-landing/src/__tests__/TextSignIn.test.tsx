import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PortalView } from "../views/PortalView";

const config = {
  hotelName: "Hotel Lumen", logoAssetId: null, backgroundAssetId: null, brandColor: "#1f6f5c", font: "system", welcomeText: "", termsText: "Be nice.", termsButton: "Connect for free", codeButton: "Connect",
  methodTerms: false, methodCode: false, methodRoom: false, methodSms: true, textCountries: [{ iso: "AU", dial: "61" }, { iso: "NZ", dial: "64" }], layout: "card", theme: "light", showSpeed: true,
  freeNote: "", codeHeading: "", codeHint: "", onlineText: "", language: "en", welcomeCast: false, welcomeMenus: false, welcomePages: false, freePlan: { name: "Lobby", durationMinutes: 60 }, plans: [],
};
function serve(cfg: object, answers: [number, object | null][]) {
  const sent: [string, unknown][] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(String(url), "http://x").pathname;
    if (init?.method === "POST") {
      sent.push([path, JSON.parse(String(init.body))]);
      const [status, body] = answers.shift()!;
      return new Response(body && JSON.stringify(body), { status });
    }
    return new Response(JSON.stringify(path === "/api/portal/config" ? cfg : path === "/api/portal/status" ? { online: false } : []));
  }));
  return sent;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const ask = async (number: string) => {
  fireEvent.change(await screen.findByLabelText("Mobile number"), { target: { value: number } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Text me a code" }));
};

it("sends a code to the chosen country's number, then signs in with it", async () => {
  const sent = serve(config, [[204, null], [400, { message: "That code isn't right." }], [200, { online: true, planName: "Lobby", expiresAt: new Date().toISOString() }]]);
  render(<PortalView />);
  const button = await screen.findByRole("button", { name: "Text me a code" });
  expect(button).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("Country"), { target: { value: "NZ" } });
  await ask("021 123 456");
  const box = await screen.findByLabelText("Code from the text");
  expect(screen.getByText(/021 123 456/)).toBeTruthy();
  fireEvent.change(box, { target: { value: "12345 6" } });
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect((await screen.findByRole("alert")).textContent).toBe("That code isn't right.");
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  expect(await screen.findByText("You're online")).toBeTruthy();
  const signin = ["/api/portal/signin", { method: "sms", code: "123456" }];
  expect(sent).toEqual([["/api/portal/sms", { country: "NZ", number: "021 123 456" }], signin, signin]);
});

it("keeps the number when the text couldn't be sent, and lets a guest change it", async () => {
  serve({ ...config, textCountries: [{ iso: "AU", dial: "61" }] }, [[400, { message: "We couldn’t send a text to that number." }], [204, null]]);
  render(<PortalView />);
  // One country needs no list.
  await screen.findByLabelText("Mobile number");
  expect(screen.queryByLabelText("Country")).toBeNull();
  await ask("0412");
  expect((await screen.findByRole("alert")).textContent).toContain("couldn’t send");
  expect(screen.getByLabelText("Mobile number")).toHaveProperty("value", "0412");
  fireEvent.click(screen.getByRole("button", { name: "Text me a code" }));
  fireEvent.click(await screen.findByRole("button", { name: "Use another number" }));
  await waitFor(() => expect(screen.getByLabelText("Mobile number")).toHaveProperty("value", "0412"));
});

it("speaks the language the guest picks on the page", async () => {
  serve({ ...config, translations: { fr: { codeButton: "Se connecter" } } }, [[204, null]]);
  render(<PortalView />);
  await screen.findByRole("button", { name: "Text me a code" });
  fireEvent.change(screen.getByLabelText("Language"), { target: { value: "fr" } });
  expect(await screen.findByRole("button", { name: "M’envoyer un code" })).toBeTruthy();
  expect(screen.getByLabelText("Numéro de mobile")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Language"), { target: { value: "en" } });
  expect(await screen.findByRole("button", { name: "Text me a code" })).toBeTruthy();
});
