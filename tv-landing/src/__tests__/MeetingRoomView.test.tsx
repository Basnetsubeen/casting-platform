import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { LandingPageData } from "../types/landing";
import { MeetingRoomView, type MeetingRoom } from "../views/MeetingRoomView";

afterEach(cleanup);
const landing = { hotelName: "Test Hotel", primaryColor: "#123456", pairingSiteHost: "tv.example" } as LandingPageData;
// Mid-morning today, so “today” never rolls over while the test runs.
const base = new Date(); base.setHours(10, 0, 0, 0);
const at = (min: number) => new Date(+base + min * 60_000).toISOString();
const show = (p: Partial<MeetingRoom>, code: string | null = "1234", failing = false) => render(<MeetingRoomView landing={landing} code={code} failing={failing} room={{ room: "Boardroom", now: at(0), on: null, next: [], ...p }} />);

it("offers a code only while something is on", () => {
  show({ on: { title: "Sales", startsAt: at(-30), endsAt: at(60) }, next: [{ title: "Private event", startsAt: at(90), endsAt: at(120) }] });
  expect(screen.getByText("Sales")).toBeTruthy();
  expect(screen.getByText("1234")).toBeTruthy();
  expect(screen.getByText("Private event")).toBeTruthy();
  expect(screen.queryByText(/Casting stops/)).toBeNull();
  cleanup();
  show({ next: [{ title: "Sales", startsAt: at(90), endsAt: at(120) }] });
  expect(screen.getByText(/^Free until/)).toBeTruthy();
  expect(screen.queryByText("1234")).toBeNull();
});
it("warns before the end, and says when a code can't be read", () => {
  show({ on: { title: "Sales", startsAt: at(-30), endsAt: at(5) } }, null, true);
  expect(screen.getByText("Ends in 5 minutes. Casting stops then.")).toBeTruthy();
  expect(screen.getByText(/can’t be read right now/)).toBeTruthy();
  cleanup();
  show({ on: { title: "Sales", startsAt: at(8), endsAt: at(60) } });
  expect(screen.getByText(/^Starts in 8 minutes/)).toBeTruthy();
});
