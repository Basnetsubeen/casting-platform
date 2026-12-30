import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { WeatherView } from "../views/WeatherView";
import { TvHomeView } from "../views/TvHomeView";
import type { HomeTile, TvHome } from "../types/tvHome";
import { fresh, type LocalInfo } from "../types/localInfo";
import type { LandingPageData } from "../types/landing";

const theme: TvHome["theme"] = { colors: { primary: "#123456", secondary: "#222222", tertiary: "#333333", quaternary: "#444444", text: "#ffffff" }, font: "modern", tileStyle: "pill" };
const tile: HomeTile = { id: "w1", type: "weather", label: "Weather & flights", icon: "weather", highlight: false, items: [] };
const props = { tile, theme, roomNumber: "101", tv: null };

// Readings taken a minute ago, so they count as current.
const UPDATED = new Date(Date.now() - 60_000).toISOString();
const info: LocalInfo = {
  units: "celsius",
  weather: {
    now: { temp: 25, text: "Partly cloudy", code: 2, isDay: true },
    days: [
      { date: "2026-12-05", max: 27, min: 18, text: "Partly cloudy", code: 2 },
      { date: "2026-12-06", max: 25, min: 17, text: "Slight rain", code: 61 },
      { date: "2026-12-07", max: 30, min: 20, text: "Clear sky", code: 0 },
    ],
    updatedAt: UPDATED,
  },
  airport: { iata: "SYD", name: "Sydney Kingsford Smith International Airport", city: "Sydney" },
  flights: {
    departures: [{ number: "QF 1", airline: "Qantas", place: "Singapore", placeIata: "SIN", time: "16:30", expected: "16:45", status: "Boarding", terminal: "1", gate: "54" }],
    arrivals: [{ number: "JQ 502", airline: "Jetstar", place: "Coolangatta", placeIata: "OOL", time: "15:10", status: "" }],
    updatedAt: UPDATED,
  },
  attribution: ["Weather data by Open-Meteo.com", "Flight data by AeroDataBox"],
};

it("shows the time in the cities the hotel chose, and skips one the TV doesn't know", () => {
  render(<WeatherView {...props} info={{ ...info, clocks: ["America/New_York", "Mars/Base"] }} />);
  const clocks = screen.getByRole("region", { name: "World clock" });
  expect(clocks.textContent).toContain("New York" + new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(Date.now()));
  expect(clocks.textContent).not.toContain("Base");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

describe("weather and flights view", () => {
  it("shows the weather now and the next days", () => {
    render(<WeatherView {...props} info={info} />);
    expect(screen.getByText("25°C")).toBeTruthy();
    expect(screen.getAllByText("Partly cloudy").length).toBeGreaterThan(0);
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("27° / 18°")).toBeTruthy();
    expect(screen.getByText("Slight rain")).toBeTruthy();
  });

  it("shows departures first and switches to arrivals", () => {
    render(<WeatherView {...props} info={info} />);
    expect(screen.getByText(/Sydney Kingsford Smith/)).toBeTruthy();
    expect(screen.getByText("QF 1")).toBeTruthy();
    expect(screen.getByText("Singapore")).toBeTruthy();
    expect(screen.getByText("Now 16:45")).toBeTruthy();
    expect(screen.getByText("Boarding")).toBeTruthy();
    expect(screen.getByText("T1 · Gate 54")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Departures" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Arrivals" }));
    expect(screen.getByText("JQ 502")).toBeTruthy();
    expect(screen.queryByText("QF 1")).toBeNull();
  });

  it("names its sources", () => {
    render(<WeatherView {...props} info={info} />);
    expect(screen.getByText("Weather data by Open-Meteo.com · Flight data by AeroDataBox")).toBeTruthy();
  });

  it("says plainly when there is nothing to show", () => {
    render(<WeatherView {...props} info={{ units: "celsius", weather: null, airport: { iata: "SYD", name: "Sydney", city: "Sydney" }, flights: null, attribution: [] }} />);
    expect(screen.getByText("Weather isn't available right now.")).toBeTruthy();
    expect(screen.getByText("Flight times aren't available right now.")).toBeTruthy();
    cleanup();
    render(<WeatherView {...props} info={null} />);
    expect(screen.getByText("Weather isn't available right now.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Departures" })).toBeNull();
  });

  it("uses Fahrenheit when the hotel chose it", () => {
    render(<WeatherView {...props} info={{ ...info, units: "fahrenheit" }} />);
    expect(screen.getByText("25°F")).toBeTruthy();
  });
});

describe("data age on the TV", () => {
  it("drops weather after 3 hours and flights after 1 hour, even when the backend can't be reached", () => {
    const at = Date.parse(UPDATED);
    expect(fresh(info, at + 59 * 60_000)).toEqual(info);
    const later = fresh(info, at + 61 * 60_000)!;
    expect(later.flights).toBeNull();
    expect(later.weather).not.toBeNull();
    expect(later.attribution).toEqual(["Weather data by Open-Meteo.com"]);
    expect(fresh(info, at + 181 * 60_000)!.weather).toBeNull();
    expect(fresh(null, at)).toBeNull();
  });

  it("says when the board was updated and labels departed and landed times", () => {
    const f = info.flights!;
    render(<WeatherView {...props} info={{ ...info, flights: { ...f, departures: [{ ...f.departures[0], status: "Departed" }] } }} />);
    expect(screen.getByText(/^Updated /)).toBeTruthy();
    expect(screen.getByText("Left 16:45")).toBeTruthy();
  });
});

describe("TV home weather line", () => {
  const home: TvHome = { className: "C", theme, showWelcome: true, showClock: true, showWeather: true, announcements: [], tiles: [] };
  const landing = { id: "l", hotelName: "Hotel Lumen", showDateTime: true, showTemperature: true, weatherDisplay: "21°C", weatherLabel: "Outside" } as LandingPageData;

  it("prefers the live reading over the typed one", () => {
    render(<TvHomeView home={home} landing={landing} roomNumber="101" guestExperience={null} tv={null} localInfo={info} />);
    expect(screen.getByText("Outside 25°C · Partly cloudy")).toBeTruthy();
  });

  it("falls back to the typed line without a live reading", () => {
    render(<TvHomeView home={home} landing={landing} roomNumber="101" guestExperience={null} tv={null} localInfo={{ ...info, weather: null }} />);
    expect(screen.getByText("Outside 21°C")).toBeTruthy();
  });
});

describe("App route", () => {
  it("opens the weather tile with live data", async () => {
    const home: TvHome = { className: "C", theme, showWelcome: true, showClock: true, showWeather: true, announcements: [], tiles: [tile] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url.includes("/api/tv/home") ? home : url.includes("/api/tv/local-info") ? info : url.includes("landing") ? { id: "l", hotelName: "H" } : {}),
    })));
    window.history.replaceState({}, "", "/?view=weather&room=101&tile=w1");
    render(<App />);
    await waitFor(() => expect(screen.getByText("QF 1")).toBeTruthy());
  });
});
