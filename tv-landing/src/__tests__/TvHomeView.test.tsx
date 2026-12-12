import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { TvHomeView } from "../views/TvHomeView";
import { tileHref } from "../utils/theme";
import type { LandingPageData } from "../types/landing";
import type { HomeTile, TvHome } from "../types/tvHome";

const tile = (id: string, type: HomeTile["type"], label: string, extra: Partial<HomeTile> = {}): HomeTile => ({ id, type, label, icon: type, highlight: false, items: [], ...extra });

const home: TvHome = {
  className: "Standard",
  theme: { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" },
  showWelcome: true,
  showClock: true,
  showWeather: true,
  announcements: [],
  tiles: [tile("t1", "cast", "Cast"), tile("t2", "menus", "Menus", { items: [{ id: "m1" }] }), tile("t3", "wifi", "Connect", { wifi: { networkName: "Lumen" } })],
};

const landing = { id: "l", hotelName: "Hotel Lumen", showDateTime: true, showTemperature: true, weatherDisplay: "21°C", weatherLabel: "Outside" } as LandingPageData;
const guest = { personalizedWelcome: "Welcome, Ada" } as never;

const view = (h: TvHome, tv: string | null = null) =>
  render(<TvHomeView home={h} landing={landing} roomNumber="101" guestExperience={guest} tv={tv} />);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

describe("TvHomeView", () => {
  it("shows the class's tiles in order with links", () => {
    view(home, "tv9");
    const links = screen.getAllByRole("link").filter((a) => a.classList.contains("tv-nav-item"));
    expect(links.map((a) => a.textContent)).toEqual(["Cast", "Menus", "Connect"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "?room=101&tv=tv9",
      "?view=menus&room=101&tile=t2&tv=tv9",
      "?view=wifi&room=101&tile=t3&tv=tv9",
    ]);
  });

  it("builds page links from the page slug", () => {
    expect(tileHref(tile("p", "page", "Spa", { items: [{ slug: "spa" }] }), "101", null)).toBe("?view=page&slug=spa&room=101");
  });

  it("applies the theme as CSS variables", () => {
    const { container } = view(home);
    const shell = container.firstElementChild as HTMLElement;
    expect(shell.style.getPropertyValue("--tv-primary")).toBe("#123456");
    expect(shell.style.getPropertyValue("--tv-tile-radius")).toBe("999px");
  });

  it("puts the class font on the shell the headline inherits from", () => {
    const { container } = view(home);
    expect((container.firstElementChild as HTMLElement).style.getPropertyValue("--tv-font")).toContain("DM Sans");
    const rule = readFileSync(resolve(__dirname, "../app.css"), "utf8").match(/\.tv-headline \{[^}]*\}/)![0];
    expect(rule).toContain("var(--tv-font");
  });

  it("keeps the image separate from welcome text and handles URLs as image sources, not CSS", () => {
    const src = 'http://x/a".png';
    const { container } = view({ ...home, theme: { ...home.theme, backgroundImageUrl: src } });
    expect((container.firstElementChild as HTMLElement).style.backgroundImage).toBe("");
    expect(container.querySelector(".tv-stage--split > .tv-feature > img")?.getAttribute("src")).toBe(src);
    expect(screen.getByRole("heading").closest(".tv-welcome-block")).toBeTruthy();
  });

  it("avoids repeating the hotel name when it is already the welcome headline", () => {
    render(<TvHomeView home={home} landing={landing} roomNumber="101" guestExperience={null} tv={null} />);
    expect(screen.getAllByText(landing.hotelName)).toHaveLength(1);
    expect(screen.getByRole("heading").textContent).toBe(landing.hotelName);
  });

  it("lets media use the entire central area when there is no welcome copy", () => {
    const { container } = render(<TvHomeView home={{ ...home, showWelcome: false, tiles: [] }}
      landing={{ ...landing, tvBackgroundImageUrl: "/poster.jpg" }} roomNumber="101" guestExperience={null} tv={null} />);
    expect(container.querySelector(".tv-stage > .tv-feature > img")?.getAttribute("src")).toBe("/poster.jpg");
    expect(container.querySelector(".tv-stage--split")).toBeNull();
    expect(container.querySelector(".tv-welcome-block")).toBeNull();
    expect(screen.getByText(landing.hotelName)).toBeTruthy();
  });

  it("shows the welcome line, clock and weather when the class allows them", () => {
    view(home);
    expect(screen.getByText("Welcome, Ada")).toBeTruthy();
    expect(screen.getByText("Outside 21°C")).toBeTruthy();
    expect(document.querySelector(".tv-time")).toBeTruthy();
  });

  it("hides the welcome line, clock and weather when the class turns them off", () => {
    view({ ...home, showWelcome: false, showClock: false, showWeather: false });
    expect(screen.queryByText("Welcome, Ada")).toBeNull();
    expect(screen.queryByText("Outside 21°C")).toBeNull();
    expect(document.querySelector(".tv-time")).toBeNull();
  });

  it("uses the class switches alone for the clock and weather", () => {
    render(<TvHomeView home={home} landing={{ ...landing, showDateTime: false, showTemperature: false }} roomNumber="101" guestExperience={guest} tv={null} />);
    expect(document.querySelector(".tv-time")).toBeTruthy();
    expect(screen.getByText("Outside 21°C")).toBeTruthy();
  });

  it("names the logo after the hotel", () => {
    view({ ...home, theme: { ...home.theme, logoUrl: "/logo.png" } });
    expect(screen.getByAltText("Hotel Lumen").getAttribute("src")).toBe("/logo.png");
  });

  it("keeps the pre-class look for the clock, tiles and shell text", () => {
    const css = readFileSync(resolve(__dirname, "../app.css"), "utf8");
    const rule = (sel: string) => css.match(new RegExp(`(^|\\n)${sel.replace(/[.]/g, "\\.")} \\{[^}]*\\}`))![0];
    expect(css).not.toContain("--tv-quaternary");
    expect(rule(".tv-shell")).toContain("color: var(--ec-on-night);");
    expect(rule(".tv-date")).toContain("color: var(--ec-on-night-muted);");
    expect(rule(".tv-time")).not.toContain("color:");
    expect(rule(".tv-nav-item")).toContain("background: none;");
    expect(rule(".tv-nav-item")).toContain("color: var(--ec-on-night-muted);");
    expect(css).toMatch(/\.tv-nav-item:hover,\n\.tv-nav-item:focus-visible \{[^}]*background: rgba\(244, 239, 230, 0\.08\);/);
    expect(css).toMatch(/\.tv-nav-item:focus-visible,\n\.tv-cta:focus-visible \{[^}]*outline: 3px solid var\(--tv-primary/);
    expect(rule(".tv-nav-item--active")).toContain("background: var(--tv-primary");
  });

  it("shows the announcements banner", () => {
    view({ ...home, announcements: [{ id: "a", title: "Pool closed", message: "Maintenance until 5pm", priority: "high", isActive: true, startDate: null, endDate: null, backgroundColor: null, textColor: null }] });
    expect(screen.getByText("Pool closed")).toBeTruthy();
    expect(screen.getByText("Maintenance until 5pm")).toBeTruthy();
  });

  it("only offers Dining & menus when the class has a menus tile", () => {
    view(home);
    expect(screen.getByText("Dining & menus").getAttribute("href")).toBe("?view=menus&room=101&tile=t2");
    cleanup();
    view({ ...home, tiles: [home.tiles[0]] });
    expect(screen.queryByText("Dining & menus")).toBeNull();
  });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("App home", () => {
  it("keeps the last home on a failed refresh", async () => {
    vi.useFakeTimers();
    window.history.replaceState({}, "", "/?view=tv&room=101");
    let homeCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("/api/tv/home")) return ++homeCalls === 1 ? json(home) : json({ message: "boom" }, 500);
      if (u.includes("/api/landing-page")) return json(landing);
      return json({});
    }));
    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(screen.getByText("Menus")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(homeCalls).toBeGreaterThan(1);
    expect(screen.getByText("Menus")).toBeTruthy();
  });

  it("renders a preview from the parent window's message", async () => {
    window.history.replaceState({}, "", "/?view=tv&room=101&preview=1");
    const fetchMock = vi.fn(async (url: string) => (String(url).includes("/api/landing-page") ? json(landing) : json({})));
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    // A message from some other window is ignored.
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "tv-preview", home }, source: {} as Window })); });
    expect(screen.queryByText("Menus")).toBeNull();
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { type: "tv-preview", home }, source: window.parent })); });
    await waitFor(() => expect(screen.getByText("Menus")).toBeTruthy());
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/tv/home"))).toBe(false);
    // The console preview must not show a real guest's name.
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/guest-experience"))).toBe(false);
  });
});
