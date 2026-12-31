import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Passpoint } from "../views/Passpoint";
import { PortalView, freeFor, speed, textOn } from "../views/PortalView";

describe("portal text helpers", () => {
  it("formats free time and speed the way guests read them", () => {
    expect([30, 60, 90, 120, 1440, 4320].map(freeFor)).toEqual(["30 minutes", "1 hour", "1.5 hours", "2 hours", "1 day", "3 days"]);
    expect(speed(10000)).toBe("Up to 10 Mbps");
    expect(speed(2500)).toBe("Up to 2.5 Mbps");
  });

  it("puts dark text on light brand colours", () => {
    expect(textOn("#1f6f5c")).toBe("#fff");
    expect(textOn("#f5d76e")).toBe("#111418");
  });
});

const config = {
  hotelName: "Hotel Lumen",
  logoAssetId: null,
  backgroundAssetId: null,
  brandColor: "#1f6f5c",
  font: "system",
  welcomeText: "Welcome",
  termsText: "Be nice.",
  termsButton: "Connect for free",
  codeButton: "Connect",
  methodTerms: true,
  methodCode: true,
  layout: "cover",
  theme: "light",
  showSpeed: true,
  freeNote: "No code needed.",
  codeHeading: "Have an access code?",
  codeHint: "On your key card.",
  onlineText: "Enjoy",
  freePlan: { name: "Free Wi-Fi", durationMinutes: 120, downKbps: 10000, upKbps: 2000 },
};

const menus = [
  { id: "m1", name: "In-room dining", description: "Delivered to your room", isActive: true, items: [
    { id: "i1", name: "Seasonal soup", description: "Chef's choice", price: "$12", isAvailable: true },
    { id: "i2", name: "Sold-out cake", description: null, price: "$9", isAvailable: false },
  ] },
  { id: "m2", name: "Hidden menu", description: null, isActive: false, items: [] },
];
const pages = [
  { id: "p1", title: "Pillow menu", content: "Soft, firm or **memory foam**.", isActive: true },
  { id: "p2", title: "Draft page", content: "Not ready", isActive: false },
  { id: "p3", title: "Empty page", content: "", isActive: true },
];
const online = { online: true, planName: "Free Wi-Fi", expiresAt: new Date(Date.now() + 7200_000).toISOString(), downKbps: 10000 };

function mockApi(cfg: object, status: object = { online: false }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = String(url);
      const body = u.endsWith("/api/portal/config") ? cfg : u.endsWith("/api/menus") ? menus : u.endsWith("/api/pages") ? pages : status;
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PortalView", () => {
  it("shows the free plan's time and speed, and enables connect only after the terms are accepted", async () => {
    mockApi(config);
    render(<PortalView />);
    expect(await screen.findByText("Free for 2 hours")).toBeTruthy();
    expect(screen.getByText("Up to 10 Mbps")).toBeTruthy();
    const connect = screen.getByRole("button", { name: "Connect for free" }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(connect.disabled).toBe(false);
  });

  it("hides the speed when the hotel turns it off", async () => {
    mockApi({ ...config, showSpeed: false });
    render(<PortalView />);
    await screen.findByText("Free for 2 hours");
    expect(screen.queryByText("Up to 10 Mbps")).toBeNull();
  });
});

describe("room number and surname sign-in", () => {
  it("sends the room and surname, and shows the hotel's answer when they don't match", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith("/api/portal/signin")) {
          sent.push(JSON.parse(String(init?.body)));
          return new Response(JSON.stringify({ message: "We couldn't match that room number and surname." }), { status: 400 });
        }
        const body = String(url).endsWith("/api/portal/config") ? { ...config, methodRoom: true, roomHeading: "Staying with us?" } : { online: false };
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    render(<PortalView />);
    fireEvent.click(await screen.findByRole("button", { name: "Room" }));
    await screen.findByText("Staying with us?");
    const connect = screen.getAllByRole("button", { name: "Connect" })[0] as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Room"), { target: { value: "101" } });
    fireEvent.change(screen.getByLabelText("Surname"), { target: { value: "Müller" } });
    fireEvent.click(connect);
    expect((await screen.findByRole("alert")).textContent).toBe("We couldn't match that room number and surname.");
    expect(sent).toEqual([{ method: "room", room: "101", surname: "Müller" }]);
  });

  it("is hidden until the hotel turns it on", async () => {
    mockApi(config);
    render(<PortalView />);
    await screen.findByText("Free for 2 hours");
    expect(screen.queryByLabelText("Surname")).toBeNull();
  });
});

describe("welcome page once online", () => {
  it("offers casting to the room TV, active menus with available items, and the hotel's info pages", async () => {
    mockApi({ ...config, welcomeCast: true, welcomeMenus: true, welcomePages: true }, online);
    render(<PortalView />);
    expect(await screen.findByText("You're online")).toBeTruthy();
    expect(screen.getByRole("link", { name: /cast to your room tv/i }).getAttribute("href")).toBe("/?pair=1");
    expect(await screen.findByText("In-room dining")).toBeTruthy();
    expect(screen.getByText("Seasonal soup")).toBeTruthy();
    expect(screen.queryByText("Sold-out cake")).toBeNull();
    expect(screen.queryByText("Hidden menu")).toBeNull();
    expect(screen.getByText("Pillow menu")).toBeTruthy();
    expect(screen.queryByText("Draft page")).toBeNull();
    expect(screen.queryByText("Empty page")).toBeNull();
  });

  it("shows only what the hotel switched on", async () => {
    mockApi({ ...config, welcomeCast: false, welcomeMenus: false, welcomePages: true }, online);
    render(<PortalView />);
    expect(await screen.findByText("Pillow menu")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /cast to your room tv/i })).toBeNull();
    expect(screen.queryByText("In-room dining")).toBeNull();
  });
});

describe("Passpoint", () => {
  const phone = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)", android = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko)";
  const show = (ua: string) => { cleanup(); render(<Passpoint apiBase="http://hotel" ua={ua} />); return screen.queryByRole("link")?.getAttribute("href") ?? null; };
  it("gives each phone its own file, and says where to go from the phone's sign-in window", () => {
    expect(show(phone + " Version/19.0 Mobile/15E148 Safari/604.1")).toBe("http://hotel/api/portal/passpoint?kind=apple");
    expect(show(android + " Chrome/140.0 Mobile Safari/537.36")).toBe("http://hotel/api/portal/passpoint?kind=android");
    expect(show(phone + " Mobile/15E148")).toBeNull();
    expect(document.body.textContent).toContain("in Safari");
    expect(show("Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36")).toBeNull();
    expect(document.body.textContent).toContain("in Chrome");
    expect(show("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBeNull();
    expect(document.body.textContent).toBe("");
  });
  it("is offered only when the hotel has it", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(phone + " Version/19.0 Mobile/15E148 Safari/604.1");
    mockApi(config, { ...online, passpoint: true });
    render(<PortalView />);
    expect(await screen.findByRole("link", { name: "Connect by itself next time" })).toBeTruthy();
    cleanup();
    mockApi(config, online);
    render(<PortalView />);
    await screen.findByText("You're online");
    expect(screen.queryByRole("link", { name: "Connect by itself next time" })).toBeNull();
    vi.restoreAllMocks();
  });
});

describe("hotel TV link", () => {
  it("appears only when the hotel's live TV is available to this guest", async () => {
    mockApi(config, { ...online, liveTv: true });
    render(<PortalView />);
    expect(await screen.findByRole("link", { name: "Watch hotel TV" })).toBeTruthy();
    cleanup();
    mockApi(config, { ...online, liveTv: false });
    render(<PortalView />);
    await screen.findByText("You're online");
    expect(screen.queryByRole("link", { name: "Watch hotel TV" })).toBeNull();
  });
});

describe("hotel branding and available methods", () => {
  it("offers code access when there is no active free plan", async () => {
    mockApi({ ...config, freePlan: null, networkName: "Guest", headline: "Hello", codePlaceholder: "Voucher" });
    render(<PortalView />);
    expect(await screen.findByPlaceholderText("Voucher")).toBeTruthy();
    expect(screen.getByText("Hello")).toBeTruthy();
    expect(screen.getByText("Guest")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("uses preferred method and retains entered code when switching", async () => {
    mockApi({ ...config, primaryMethod: "code", codeLabel: "Voucher", showHelp: false });
    render(<PortalView />);
    const input = await screen.findByRole("textbox", { name: "Voucher" });
    fireEvent.change(input, { target: { value: "ABC123" } });
    fireEvent.click(screen.getByRole("button", { name: "Free Wi-Fi" }));
    expect(screen.getByRole("checkbox")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Voucher" }));
    expect(screen.getByDisplayValue("ABC123")).toBeTruthy();
    expect(screen.queryByText("Need help?")).toBeNull();
  });

  it("respects connected-page labels and visibility even for guests eligible for TV", async () => {
    mockApi({ ...config, onlineHeading: "Connected", castHeading: "My TV", welcomeTv: false, showNetwork: false, networkName: "Hidden" }, { ...online, liveTv: true });
    render(<PortalView />);
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.getByText("My TV")).toBeTruthy();
    expect(screen.queryByText("Hidden")).toBeNull();
    expect(screen.queryByText("Watch hotel TV")).toBeNull();
  });

  describe("hotel website", () => {
    const site = "https://www.example-hotel.com/";
    const opened = vi.fn();
    const watch = (e: MouseEvent) => {
      const a = (e.target as Element).closest("a");
      if (a) { e.preventDefault(); opened(a.href); }
    };
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); opened.mockClear(); document.addEventListener("click", watch); });
    afterEach(() => { document.removeEventListener("click", watch); vi.useRealTimers(); });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    it("opens shortly after a guest signs in", async () => {
      mockApi({ ...config, websiteUrl: site });
      render(<PortalView />);
      fireEvent.click(await screen.findByRole("checkbox"));
      mockApi({ ...config, websiteUrl: site }, online);
      fireEvent.click(screen.getByRole("button", { name: "Connect for free" }));
      expect(await screen.findByText("You're online")).toBeTruthy();
      expect(opened).not.toHaveBeenCalled();
      await wait(9000);
      expect(opened.mock.calls).toEqual([[site]]);
    });

    it("only offers the button to a guest who was already online", async () => {
      mockApi({ ...config, websiteUrl: site }, online);
      render(<PortalView />);
      expect(await screen.findByText("Open hotel website")).toBeTruthy();
      await wait(20000);
      expect(opened).not.toHaveBeenCalled();
    });
  });
});
