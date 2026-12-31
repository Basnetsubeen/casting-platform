import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { TvHomeView } from "../views/TvHomeView";
import { tileHref } from "../utils/theme";
import type { LandingPageData } from "../types/landing";
import type { HomeTile, TvHome } from "../types/tvHome";

const tile = (id: string, type: HomeTile["type"], label: string, extra: Partial<HomeTile> = {}): HomeTile => ({ id, type, label, icon: type, highlight: false, items: [], ...extra });

const home: TvHome = {
  className: "Standard", liveTv: "off",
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
  localStorage.clear();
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

  it("an offer opens its tile with the remote, and the hotel learns it was opened", () => {
    localStorage.setItem("roomTvToken", "t".repeat(64));
    const sent = vi.fn().mockResolvedValue(new Response(null, { status: 204 })); vi.stubGlobal("fetch", sent);
    const offer = { id: "o", title: "Late supper", message: "Until midnight", priority: "NORMAL", isActive: true, startDate: null, endDate: null, backgroundColor: null, textColor: null, tile: "menus", imageUrl: null };
    view({ ...home, tiles: [tile("m", "menus", "Dining")], announcements: [offer, { ...offer, id: "p", title: "No such tile", tile: "films" }] });
    const link = screen.getByRole("link", { name: /Late supper/ });
    expect(link.getAttribute("href")).toContain("view=menus");
    expect(screen.queryByRole("link", { name: /No such tile/ })).toBeNull();
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.keyDown(window, { key: "ArrowUp" }); fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(document.activeElement).toBe(link);
    fireEvent.click(link);
    expect(JSON.parse(sent.mock.calls.find(([u]) => String(u).endsWith("/api/tv/launch"))![1].body)).toEqual({ feature: "menus", campaign: "o" });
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

describe("Scheduled TV home", () => {
  const scheduled: TvHome = { ...home, theme: { ...home.theme, dayStart: 8, duskStart: 20, idleSeconds: 60, backgroundVideoId:"film" } };
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

  it("changes scene at the configured hour without refreshing the feed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 13, 19, 59, 55));
    const {container} = view(scheduled);
    expect(container.firstElementChild?.getAttribute("data-scene")).toBe("day");
    advance(10000);
    expect(container.firstElementChild?.getAttribute("data-scene")).toBe("dusk");
    expect(screen.getByText("Good evening")).toBeTruthy();
  });

  it("resets idle on a remote command, survives a poll and consumes the wake key", () => {
    vi.useFakeTimers();
    const {container,rerender} = view(scheduled);
    advance(50000);
    fireEvent.keyDown(document,{key:"ArrowRight"});
    const target = document.activeElement;
    expect(target?.textContent).toBe("Menus");
    const click = vi.fn((e: Event) => e.preventDefault());
    target?.addEventListener("click",click);
    advance(30000);
    rerender(<TvHomeView home={{...scheduled}} landing={landing} roomNumber="101" guestExperience={guest} tv={null} />);
    expect(container.querySelector("video")).toBeNull();
    advance(30000);
    expect(container.querySelector("video")).toBeTruthy();
    fireEvent.keyDown(document,{key:"Enter"});
    expect(container.querySelector("video")).toBeNull();
    expect(document.activeElement).toBe(target);
    expect(click).not.toHaveBeenCalled();
  });

  it("can display a quiet clock instead and wakes when an announcement arrives", () => {
    vi.useFakeTimers();
    const quiet = {...scheduled,theme:{...scheduled.theme,idleClock:true}};
    const {container,rerender} = view(quiet);
    advance(60000);
    expect(container.querySelector(".vista-idle time")).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();
    const announcements = [{id:"n",title:"Notice",message:"Maintenance",priority:"high",isActive:true,startDate:null,endDate:null,backgroundColor:null,textColor:null}];
    rerender(<TvHomeView home={{...quiet,announcements}} landing={landing} roomNumber="101" guestExperience={guest} tv={null} />);
    advance(90000);
    expect(container.querySelector(".vista-idle")).toBeNull();
    expect(screen.getByText("Notice")).toBeTruthy();
  });

  it.each(["theme", "system"])("honours %s reduced motion and permits manual playback", (mode) => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia",()=>({matches:mode==="system"}));
    const {container} = view({...scheduled,theme:{...scheduled.theme,motion:mode!=="theme"}});
    advance(120000);
    expect(container.firstElementChild?.getAttribute("data-motion")).toBe("false");
    expect(container.querySelector("video")).toBeNull();
    fireEvent.click(screen.getByText("Watch hotel film"));
    expect(container.querySelector("video")).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Return to TV home"}));
    expect(container.querySelector("video")).toBeNull();
  });
});

it("honours fleet skyline and suppresses property film without disabling the remote", () => {
  const {container}=view({...home,theme:{...home.theme,backgroundVideoId:"hidden"},landing:{title:"Skyline suite",subtitle:"Rest well",art:"skyline"}});
  expect(container.querySelector(".tv-horizon")).toBeTruthy();
  expect(screen.queryByText("Watch hotel film")).toBeNull();
  expect(screen.getByText("Skyline suite")).toBeTruthy();
  const click = vi.fn((e: Event)=>e.preventDefault());
  screen.getByText("Connect").closest("a")!.addEventListener("click", click);
  fireEvent.keyDown(window, {key:"ArrowLeft"});
  fireEvent.keyDown(window, {key:"Select"});
  fireEvent.keyDown(window, {key:"Select",repeat:true});
  expect(click).toHaveBeenCalledOnce();
});

it("hides a stale greeting, preserves hotel navigation and restores a failed poster on reconnect", async () => {
  vi.useFakeTimers();
  window.history.replaceState({}, "", "/?view=tv&room=101");
  let offline = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("guest-experience")) return offline ? json({}, 503) : json(guest);
    if (url.includes("tv/home")) return json(home);
    if (url.includes("landing-page")) return json({ ...landing, tvBackgroundImageUrl: "/photo.jpg" });
    return json({});
  }));
  const { container } = render(<App />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText("Welcome, Ada")).toBeTruthy();
  fireEvent.error(container.querySelector(".tv-feature img")!);
  expect(container.querySelector(".tv-feature img")).toBeNull();
  offline = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(screen.queryByText("Welcome, Ada")).toBeNull();
  expect(screen.getByText("Menus")).toBeTruthy();
  offline = false;
  await act(async () => { window.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByText("Welcome, Ada")).toBeTruthy();
  expect(container.querySelector(".tv-feature img")).toBeTruthy();
});

it("highlights the room's current programme without starting playback and hides an expired listing", async () => {
  vi.useFakeTimers();
  const start = Date.now();
  const api = vi.fn().mockResolvedValueOnce(json({ channelId: "city-live", number: 7, name: "City", title: "News",
    startsAt: new Date(start - 10000), endsAt: new Date(start + 9000), next: "Travel" })).mockResolvedValueOnce(json(null));
  vi.stubGlobal("fetch", api);
  view({ ...home, liveTv: "appliance-hls", tiles: [tile("live", "iptv", "Live TV")] });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText("News")).toBeTruthy();
  expect(screen.getByText("Next · Travel")).toBeTruthy();
  fireEvent.keyDown(window, { key: "ArrowUp" });
  const quick = screen.getByRole("link", { name: /Watch now/ });
  expect(document.activeElement).toBe(quick);
  expect(quick.getAttribute("href")).toContain("room=101&tile=live&watch=city-live&starts=");
  expect(api.mock.calls[0][0]).toContain("/hls/guide?spotlight=1&room=101");
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(screen.getByText("Browse TV and radio channels")).toBeTruthy();
  expect(api.mock.calls.every(([path]) => path.includes("/guide?"))).toBe(true);
});

it("returns to working navigation if the hotel film silently stalls, then offers it on reconnect", () => {
  vi.useFakeTimers();
  const { container } = view({ ...home, theme: { ...home.theme, backgroundVideoId: "film" } });
  fireEvent.click(screen.getByText("Watch hotel film"));
  expect(container.querySelector("video")).toBeTruthy();
  act(() => { vi.advanceTimersByTime(11000); });
  expect(container.querySelector("video")).toBeNull();
  expect(screen.queryByText("Watch hotel film")).toBeNull();
  expect(screen.getByText("Menus")).toBeTruthy();
  fireEvent(window, new Event("online"));
  expect(screen.getByText("Watch hotel film")).toBeTruthy();
});

it("reports a visible banner once after a second and excludes previews",async()=>{
  vi.useFakeTimers();
  const fetcher=vi.fn().mockResolvedValue({ok:true,status:204});
  vi.stubGlobal("fetch",fetcher);
  let notify:(items:any[])=>void;
  vi.stubGlobal("IntersectionObserver",class {
    constructor(cb:typeof notify){notify=cb}
    observe(){}
    disconnect(){}
  });
  localStorage.setItem("roomTvToken","example");
  const sample={...home,announcements:[{id:"a",title:"Update",message:"Visit reception",updatedAt:new Date().toISOString(),isActive:true,priority:"NORMAL",startDate:null,endDate:null,backgroundColor:null,textColor:null}]};
  const reports=()=>fetcher.mock.calls.filter(([url])=>String(url).includes("announcement-receipt"));
  try {
    window.history.replaceState({},"","/?preview=1");
    view(sample);
    expect(notify!).toBeUndefined();
    cleanup();
    window.history.replaceState({},"","/");
    view(sample);
    const el=document.querySelector(".tv-announcement")!;
    Object.defineProperty(el,"getClientRects",{value:()=>[{}]});
    const show=(ratio:number)=>notify([{target:el,isIntersecting:true,intersectionRatio:ratio}]);
    show(0.2);
    await act(async()=>vi.advanceTimersByTimeAsync(1200));
    expect(reports()).toHaveLength(0);
    show(1);
    await act(async()=>vi.advanceTimersByTimeAsync(999));
    expect(reports()).toHaveLength(0);
    await act(async()=>vi.advanceTimersByTimeAsync(1));
    show(1);
    await act(async()=>vi.advanceTimersByTimeAsync(1200));
    expect(reports()).toHaveLength(1);
  }finally{localStorage.removeItem("roomTvToken")}
});

it("requires one continuous foreground second for a paired home and retries a lost receipt", async () => {
  vi.useFakeTimers();
  const send = vi.fn().mockResolvedValueOnce({ok:false,status:503}).mockResolvedValue({ok:true,status:204});
  vi.stubGlobal("fetch",send);
  let notify: ((entries:unknown[]) => void) | undefined;
  vi.stubGlobal("IntersectionObserver",class {
    constructor(cb:typeof notify){notify=cb}
    observe(){}
    disconnect(){}
  });
  const delivery = {ref:"b".repeat(32),revision:4,landingId:null};
  const sample = {...home, delivery};
  const wait = (ms:number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    view(sample);
    expect(notify).toBeUndefined();
    cleanup();
    localStorage.setItem("roomTvToken","test");
    window.history.replaceState({},"","/?preview=1");
    view(sample);
    expect(notify).toBeUndefined();
    cleanup();
    window.history.replaceState({},"","/");
    const ui = view(sample);
    const root=document.querySelector(".tv-shell")!;
    Object.defineProperty(root,"getClientRects",{value:()=>[{}]});
    const visible=(on:boolean)=>notify!([{target:root,isIntersecting:on,intersectionRatio:on?1:0}]);
    const refresh=(revision:number)=>ui.rerender(<TvHomeView home={{...home,delivery:{...delivery,revision}}}
      landing={landing} roomNumber="101" guestExperience={guest} tv={null}/>);
    visible(true);
    await wait(999);
    visible(false);
    await wait(1000);
    expect(send).not.toHaveBeenCalled();
    visible(true);
    await wait(1000);
    expect(send).toHaveBeenCalledTimes(1);
    refresh(4);
    visible(true);
    await wait(1000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[1][1].body)).toEqual(delivery);
    refresh(4);
    visible(true);
    await wait(1000);
    expect(send).toHaveBeenCalledTimes(2);
    refresh(5);
    visible(true);
    await wait(1000);
    expect(JSON.parse(send.mock.calls[2][1].body).revision).toBe(5);
  } finally { localStorage.removeItem("roomTvToken"); }
});
