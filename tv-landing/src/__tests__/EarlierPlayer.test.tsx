import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EarlierPlayer } from "../views/EarlierPlayer";
import { ProgrammeSchedule } from "../views/ProgrammeSchedule";
import { whenShown } from "../utils/earlier";
import type { IptvChannel } from "../types/tvHome";

const HOUR = 3_600_000, now = new Date(2026, 11, 25, 20, 30).getTime();
const show = (title: string, from: number, to: number) => ({ title, description: null, startsAt: new Date(now + from * HOUR).toISOString(), endsAt: new Date(now + to * HOUR).toISOString() });
const channel = { id: "c1", number: 1, name: "News", kind: "TV", source: "c1", backupSource: null, preferred: "primary" } as IptvChannel;
const film = show("Film", -4, -2);
let answers: Response[], posts: unknown[];
beforeEach(() => {
  answers = []; posts = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => { posts.push(JSON.parse(init.body as string)); return answers.shift() ?? new Response(JSON.stringify({ url: "/live/t/index.m3u8" })); }));
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) { Object.defineProperty(this, "paused", { value: false, configurable: true }); fireEvent(this, new Event("playing")); });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, "paused", { value: true, configurable: true }); fireEvent(this, new Event("pause")); });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const press = (key: string) => act(async () => { fireEvent.keyDown(window, { key }); });
async function open(onClose = vi.fn()) {
  render(<EarlierPlayer channel={channel} programme={film} onClose={onClose} />);
  await act(async () => {});
  const v = document.querySelector("video")!;
  Object.defineProperty(v, "seekable", { value: { length: 1, start: () => 0, end: () => 7200 }, configurable: true });
  await act(async () => { fireEvent(v, new Event("loadedmetadata")); fireEvent(v, new Event("timeupdate")); });
  return { v, onClose };
}

it("lists earlier programmes before the one on air, which can start again", () => {
  const onEarlier = vi.fn(), onPick = vi.fn(), current = show("Late news", -0.5, 0.5);
  render(<ProgrammeSchedule channel={channel} programmes={[current, show("Talk", 0.5, 1)]} earlier={[current, film]} now={now} reminder={null} onClose={() => {}} onPick={onPick} onEarlier={onEarlier} />);
  const rows = screen.getAllByRole("listitem").map((r) => r.textContent);
  expect(rows).toEqual(["16:30FilmWatch", "20:00Late newsFrom the start", "NowLate newsWatch", "21:00TalkRemind me"]);
  expect(document.activeElement?.textContent).toContain("Now"); // live stays the first choice
  fireEvent.click(screen.getByText("From the start"));
  expect(onEarlier).toHaveBeenCalledWith(current);
  expect(onPick).not.toHaveBeenCalled();
});
it("names the day of an older programme", () => {
  expect(whenShown(film.startsAt, now)).toBe("16:30");
  expect(whenShown(show("x", -24, -23).startsAt, now)).toBe("Thu 20:30");
});
it("plays, pauses, skips within the programme and closes with Back", async () => {
  const { v, onClose } = await open();
  expect(posts).toEqual([{ channelId: "c1", starts: film.startsAt }]);
  expect(v.getAttribute("src")).toContain("/live/t/index.m3u8");
  await press("Enter");
  expect(screen.getByRole("status").textContent).toContain("Paused, 0:00 of 2:00:00, News");
  await press("ArrowUp");
  expect(v.currentTime).toBe(300);
  await press("ArrowLeft");
  expect(v.currentTime).toBe(270);
  for (let i = 0; i < 30; i++) await press("ArrowUp");
  expect(v.currentTime).toBe(7198);
  await press("Escape");
  expect(onClose).toHaveBeenCalledOnce();
});
it("tries once more from the same place, then says so and lets the guest try again", async () => {
  const { v } = await open();
  v.currentTime = 30;
  await act(async () => { fireEvent(v, new Event("timeupdate")); fireEvent(v, new Event("error")); });
  expect(posts).toHaveLength(2);
  v.currentTime = 0;
  await act(async () => { fireEvent(v, new Event("loadedmetadata")); });
  expect(v.currentTime).toBe(30);
  await act(async () => { fireEvent(v, new Event("error")); });
  expect(screen.getByRole("status").textContent).toContain("can’t be played right now");
  answers = [new Response(JSON.stringify({ message: "This programme is no longer available." }), { status: 404 })];
  await press("Enter");
  expect(posts).toHaveLength(3);
  expect(screen.getByRole("status").textContent).toContain("no longer available");
});
