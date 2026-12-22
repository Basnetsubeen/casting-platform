import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TileFrame } from "../components/TileFrame";
import { App } from "../App";
import { EventsView, GalleryView, ServicesView, WifiView } from "../views/TileListView";
import { API_BASE } from "../utils/apiBase";
import type { HomeTile, TvHome } from "../types/tvHome";

const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const tile = (id: string, type: HomeTile["type"], label: string, extra: Partial<HomeTile> = {}): HomeTile => ({ id, type, label, icon: type, highlight: false, items: [], ...extra });
const props = (t: HomeTile) => ({ tile: t, theme, roomNumber: "101", tv: "tv9" });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

describe("tile views", () => {
  it("keeps the room and optional TV separate in the shared Back link", () => {
    const p = { ...props(tile("s1", "services", "Services")), roomNumber: "A & B" };
    const { rerender } = render(<TileFrame {...p} tv="TV#2">Guest</TileFrame>);
    const back = () => screen.getByRole("link", { name: /back/i }).getAttribute("href");
    expect(back()).toBe("?view=tv&room=A%20%26%20B&tv=TV%232");
    rerender(<TileFrame {...p} tv={null}>Guest</TileFrame>);
    expect(back()).toBe("?view=tv&room=A%20%26%20B");
  });

  it("lists only the tile's services", () => {
    const t = tile("s1", "services", "Services", { items: [{ id: "a", name: "Spa", hours: "9-5", phoneNumber: "100", description: "Relax" }] });
    const { container } = render(<ServicesView {...props(t)} />);
    expect(screen.getByText("Spa")).toBeTruthy();
    expect(screen.getByText("9-5")).toBeTruthy();
    expect(screen.getByText("100")).toBeTruthy();
    expect(screen.getByText("Relax")).toBeTruthy();
    expect(screen.getByRole("link", { name: /back/i }).getAttribute("href")).toBe("?view=tv&room=101&tv=tv9");
    expect((container.firstChild as HTMLElement).style.getPropertyValue("--tv-primary")).toBe("#123456");
  });

  it("leaves out past events", () => {
    vi.useFakeTimers({ now: new Date("2026-12-05T12:00:00") });
    const t = tile("e1", "events", "Events", {
      items: [
        { id: "1", title: "Old", startTime: "2026-12-04T19:00:00", endTime: null, location: "Hall" },
        { id: "2", title: "Running", startTime: "2026-12-05T10:00:00", endTime: "2026-12-05T14:00:00", location: null },
        { id: "3", title: "Jazz night", startTime: "2026-12-05T19:00:00", endTime: null, location: "Bar" },
      ],
    });
    render(<EventsView {...props(t)} />);
    expect(screen.queryByText("Old")).toBeNull();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("Sat, Dec 5 · 7:00 PM")).toBeTruthy();
    expect(screen.getByText("Bar")).toBeTruthy();
  });

  it("shows the Wi-Fi network name and sign-in line", () => {
    render(<WifiView {...props(tile("w", "wifi", "Connect", { wifi: { networkName: "Lumen", note: "Free" } }))} />);
    expect(screen.getByText("Lumen")).toBeTruthy();
    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.getByText("Open any web page to sign in.")).toBeTruthy();
  });

  it("says so when a list has nothing to show", () => {
    vi.useFakeTimers({ now: new Date("2026-12-05T12:00:00") });
    render(<EventsView {...props(tile("e", "events", "Events", { items: [{ id: "1", title: "Old", startTime: "2026-12-04T19:00:00", endTime: null, location: null }] }))} />);
    expect(screen.getByText("Nothing scheduled right now.")).toBeTruthy();
    cleanup();
    render(<GalleryView {...props(tile("g", "gallery", "Gallery", { items: [{ id: "2", title: "Film", url: "/f.mp4", type: "VIDEO" }] }))} />);
    expect(screen.getByText("No photos yet.")).toBeTruthy();
    cleanup();
    render(<ServicesView {...props(tile("s", "services", "Services"))} />);
    expect(screen.getByText("No services listed right now.")).toBeTruthy();
  });

  it("shows only images in the gallery", () => {
    const t = tile("g", "gallery", "Gallery", { items: [{ id: "1", title: "Pool", url: "/p.jpg", type: "IMAGE" }, { id: "2", title: "Film", url: "/f.mp4", type: "VIDEO" }] });
    const { container } = render(<GalleryView {...props(t)} />);
    expect(container.querySelectorAll("img").length).toBe(1);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(`${API_BASE}/p.jpg`);
  });

  it("serves uploaded gallery images from the API and leaves absolute urls alone", () => {
    const t = tile("g", "gallery", "Gallery", { items: [{ id: "1", title: "Up", url: "/media/files/abc", type: "IMAGE" }, { id: "2", title: "Link", url: "https://cdn.example.com/x.jpg", type: "IMAGE" }] });
    const { container } = render(<GalleryView {...props(t)} />);
    const srcs = [...container.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs).toEqual([`${API_BASE}/media/files/abc`, "https://cdn.example.com/x.jpg"]);
    expect(API_BASE).toMatch(/^https?:\/\//);
  });
});

const landing = { id: "l", hotelName: "Hotel Lumen", showDateTime: false, showTemperature: false } as never;
const home: TvHome = {
  className: "Standard", theme, showWelcome: true, showClock: false, showWeather: false, announcements: [],
  tiles: [tile("m1", "menus", "Dining", { items: [{ id: "x", name: "Breakfast", category: "FOOD", items: [{ id: "i", name: "Toast" }] }] })],
};

function stubApi() {
  const fetchMock = vi.fn(async (url: string) => ({ ok: true, json: async () => (url.includes("/api/tv/home") ? home : url.includes("landing") ? landing : {}) }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("App routing for tile views", () => {
  it("menus view shows the tile's menus only", async () => {
    const f = stubApi();
    window.history.replaceState({}, "", "/?view=menus&room=101&tile=m1");
    render(<App />);
    await waitFor(() => expect(screen.getByText("Breakfast")).toBeTruthy());
    expect(screen.getByText("Toast")).toBeTruthy();
    expect(f.mock.calls.some((c) => String(c[0]).includes("/api/menus"))).toBe(false);
  });

  it("returns home when the tile no longer exists", async () => {
    stubApi();
    window.history.replaceState({}, "", "/?view=services&room=101&tile=gone");
    render(<App />);
    await waitFor(() => expect(screen.getByRole("link", { name: "Dining" })).toBeTruthy());
  });
});
