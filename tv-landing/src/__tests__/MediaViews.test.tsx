import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { VideosView } from "../views/VideosView";
import { MusicView } from "../views/MusicView";
import { DocumentsView } from "../views/DocumentsView";
import { TvHomeView } from "../views/TvHomeView";
import type { HomeTile, PublicMedia, PublicPlaylist, TvHome } from "../types/tvHome";

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 3,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
      }),
      destroy: async () => {},
    }),
    destroy: async () => {},
  })),
}));

const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const tile = (id: string, type: HomeTile["type"], label: string, items: unknown[] = []): HomeTile => ({ id, type, label, icon: type, highlight: false, items });
const props = (t: HomeTile) => ({ tile: t, theme, roomNumber: "101", tv: null });
const media = (id: string, title: string, type: string, posterUrl: string | null = null): PublicMedia =>
  ({ id, title, description: null, url: `/media/files/${id}`, type, category: "general", isActive: true, sortOrder: 0, posterUrl });
const playlist = (id: string, name: string, kind: PublicPlaylist["kind"], items: PublicMedia[]): PublicPlaylist => ({ id, name, kind, items });
const key = (k: string) => act(() => { fireEvent.keyDown(window, { key: k }); });

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

const videos = tile("v1", "videos", "Videos", [
  playlist("p1", "Hotel tour", "VIDEO", [media("a", "Lobby", "VIDEO", "/media/files/poster-a"), media("b", "Pool", "VIDEO")]),
]);

describe("videos", () => {
  it("videos grid shows playlist and poster cards", () => {
    const { container } = render(<VideosView {...props(videos)} />);
    expect(screen.getByText("Hotel tour")).toBeTruthy();
    expect(container.querySelector("img")?.getAttribute("src")).toMatch(/:4000\/media\/files\/poster-a$/);
    expect(screen.getByText("Pool")).toBeTruthy();
  });

  it("Enter opens the player and Escape returns", () => {
    const { container } = render(<VideosView {...props(videos)} />);
    key("Enter");
    const v = container.querySelector("video")!;
    expect(v.getAttribute("src")).toMatch(/\/media\/files\/a$/);
    expect(v.getAttribute("preload")).toBe("metadata");
    key("Escape");
    expect(container.querySelector("video")).toBeNull();
    expect(screen.getByText("Hotel tour")).toBeTruthy();
  });

  it("ArrowRight seeks forward 10 s", () => {
    const { container } = render(<VideosView {...props(videos)} />);
    key("Enter");
    const v = container.querySelector("video")!;
    expect(v.currentTime).toBe(0);
    key("ArrowRight");
    expect(v.currentTime).toBe(10);
  });

  it("plays the next video in the playlist at the end", () => {
    const { container } = render(<VideosView {...props(videos)} />);
    key("Enter");
    fireEvent.ended(container.querySelector("video")!);
    expect(container.querySelector("video")!.getAttribute("src")).toMatch(/\/media\/files\/b$/);
  });
});

describe("music", () => {
  it("music Enter plays first track and ArrowRight goes to next", () => {
    const t = tile("m1", "music", "Music", [playlist("p2", "Lounge", "AUDIO", [media("s1", "Morning", "AUDIO"), media("s2", "Evening", "AUDIO")])]);
    const { container, unmount } = render(<MusicView {...props(t)} />);
    key("Enter");
    expect(screen.getByText("Now playing")).toBeTruthy();
    expect(screen.getByText("Morning")).toBeTruthy();
    expect(container.querySelector("audio")!.getAttribute("src")).toMatch(/\/media\/files\/s1$/);
    key("ArrowRight");
    expect(screen.getByText("Evening")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Shuffle" })).toBeTruthy();
    const pause = HTMLMediaElement.prototype.pause as unknown as ReturnType<typeof vi.fn>;
    pause.mockClear();
    unmount();
    expect(pause).toHaveBeenCalled();
  });

  it("survives the published lists shrinking while a track plays", () => {
    const two = tile("m1", "music", "Music", [playlist("p1", "A", "AUDIO", [media("s1", "One", "AUDIO")]), playlist("p2", "B", "AUDIO", [media("s2", "Two", "AUDIO")])]);
    const { rerender } = render(<MusicView {...props(two)} />);
    key("ArrowDown");
    key("Enter");
    expect(screen.getByText("Two")).toBeTruthy();
    const pause = HTMLMediaElement.prototype.pause as unknown as ReturnType<typeof vi.fn>;
    pause.mockClear();
    rerender(<MusicView {...props(tile("m1", "music", "Music", [playlist("p1", "A", "AUDIO", [media("s1", "One", "AUDIO")])]))} />);
    expect(screen.queryByText("Now playing")).toBeNull();
    expect(pause).toHaveBeenCalled(); // the old track must actually stop
  });

  it("closes the video player when its playlist disappears", () => {
    const two = tile("v1", "videos", "Videos", [playlist("p1", "A", "VIDEO", [media("a", "One", "VIDEO")]), playlist("p2", "B", "VIDEO", [media("b", "Two", "VIDEO")])]);
    const { container, rerender } = render(<VideosView {...props(two)} />);
    key("ArrowDown");
    key("Enter");
    expect(container.querySelector("video")).toBeTruthy();
    rerender(<VideosView {...props(tile("v1", "videos", "Videos", [playlist("p1", "A", "VIDEO", [media("a", "One", "VIDEO")])]))} />);
    expect(container.querySelector("video")).toBeNull();
  });
});

describe("documents", () => {
  it("documents shows page 1 of 3 and ArrowRight turns to page 2", async () => {
    const t = tile("d1", "documents", "Documents", [media("pdf1", "Room guide", "PDF")]);
    render(<DocumentsView {...props(t)} />);
    expect(screen.getByText("Room guide")).toBeTruthy();
    key("Enter");
    await waitFor(() => expect(screen.getByText("Page 1 of 3")).toBeTruthy());
    key("ArrowRight");
    await waitFor(() => expect(screen.getByText("Page 2 of 3")).toBeTruthy());
  });

  it("says so when the document fails to load", async () => {
    const pdfjs = await import("pdfjs-dist");
    vi.mocked(pdfjs.getDocument).mockReturnValueOnce({ promise: Promise.reject(new Error("bad")), destroy: async () => {} } as never);
    render(<DocumentsView {...props(tile("d1", "documents", "Documents", [media("pdf1", "Room guide", "PDF")]))} />);
    key("Enter");
    await waitFor(() => expect(screen.getByText("This document can't be shown right now.")).toBeTruthy());
  });
});

describe("empty states", () => {
  it("empty states", () => {
    render(<VideosView {...props(tile("v", "videos", "Videos"))} />);
    expect(screen.getByText("No videos to show yet.")).toBeTruthy();
    cleanup();
    render(<MusicView {...props(tile("m", "music", "Music"))} />);
    expect(screen.getByText("No music to show yet.")).toBeTruthy();
    cleanup();
    render(<DocumentsView {...props(tile("d", "documents", "Documents"))} />);
    expect(screen.getByText("No documents to show yet.")).toBeTruthy();
  });
});

const landing = { id: "l", hotelName: "Hotel Lumen", showDateTime: false, showTemperature: false } as never;

describe("TV home media", () => {
  it("waits for guest activation, plays full screen and falls back to the image, then the welcome alone", () => {
    const home: TvHome = { className: "C", theme: { ...theme, backgroundImageUrl: "http://x/bg.jpg", backgroundVideoId: "vid9" }, showWelcome: true, showClock: false, showWeather: false, announcements: [], tiles: [] };
    const { container } = render(<TvHomeView home={home} landing={landing} roomNumber="101" guestExperience={null} tv={null} />);
    expect(container.querySelector("video")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Watch hotel film" }));
    const v = container.querySelector("video")!;
    expect(v.getAttribute("src")).toMatch(/\/media\/files\/vid9$/);
    expect(v.muted).toBe(true);
    expect(v.loop).toBe(true);
    expect(container.querySelector(".vista-idle > video")).toBe(v);
    expect(container.querySelector("img")).toBeNull();
    fireEvent.error(v);
    expect(container.querySelector("video")).toBeNull();
    const image = container.querySelector(".tv-stage--split > .tv-feature > img")!;
    expect(image.getAttribute("src")).toBe("http://x/bg.jpg");
    fireEvent.error(image);
    expect(container.querySelector(".tv-stage--split")).toBeNull();
    expect(screen.getByRole("heading").textContent).toBe("Hotel Lumen");
  });
});

describe("App route", () => {
  it("App routes view=videos", async () => {
    const home: TvHome = { className: "C", theme, showWelcome: true, showClock: false, showWeather: false, announcements: [], tiles: [videos] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url.includes("/api/tv/home") ? home : url.includes("landing") ? { id: "l", hotelName: "H" } : {}),
    })));
    window.history.replaceState({}, "", "/?view=videos&room=101&tile=v1");
    render(<App />);
    await waitFor(() => expect(screen.getByText("Hotel tour")).toBeTruthy());
  });
});
