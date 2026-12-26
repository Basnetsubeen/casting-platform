import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EnterpriseCastingView } from "../views/EnterpriseCastingView";
import type { LandingPageData } from "../types/landing";

const data = {
  hotelName: "Hotel",
  welcomeTitle: "Welcome",
  instructions: [
    { id: "cast", stepNumber: 2, title: "Stream", description: "Choose", sortOrder: 2, iconType: "cast" },
    { id: "scan", stepNumber: 1, title: "Scan", description: "Phone", sortOrder: 1, iconType: "qr" },
  ],
} as LandingPageData;
const props = () => ({
  roomNumber: "201",
  data,
  pairingUrl: "https://example.test/room",
  pairingLoading: false,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});
const tick = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const active = () => document.querySelector('[aria-current="step"]')?.textContent;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("cycles in configured order, pauses on selection and resumes on request", () => {
  render(<EnterpriseCastingView {...props()} />);
  expect(active()).toContain("Scan");
  tick(8000);
  expect(active()).toContain("Stream");
  fireEvent.click(screen.getByText("Scan"));
  tick(8000);
  expect(active()).toContain("Scan");
  fireEvent.click(screen.getByText(/Resume guide/));
  tick(8000);
  expect(active()).toContain("Stream");
});
it("lets a remote enlarge the code and cannot show an expired or failed code", () => {
  const initial = props();
  const view = render(<EnterpriseCastingView {...initial} />);
  fireEvent.keyDown(window, { key: "Enter" });
  expect(screen.getByLabelText("Close enlarged code")).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByLabelText("Enlarge pairing code")).toBeTruthy();
  view.rerender(<EnterpriseCastingView {...initial} pairingFailed />);
  expect(screen.getByText("Reconnecting…")).toBeTruthy();
  expect(document.querySelector(".cast-square")).toBeNull();
  view.rerender(<EnterpriseCastingView {...initial} />);
  fireEvent.keyDown(window, { key: "Enter" });
  tick(60000);
  expect(document.querySelector(".cast-square")).toBeNull();
  expect(screen.getByText("Refreshing room code…")).toBeTruthy();
});
it("respects reduced motion and a custom guide without a code", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  render(
    <EnterpriseCastingView
      {...props()}
      data={{ ...data, instructions: data.instructions.map((i) => ({ ...i, iconType: "cast" })) }}
    />,
  );
  tick(8000);
  expect(active()).toContain("Scan");
  expect(screen.queryByText(/Pause guide/)).toBeNull();
  expect(screen.getByText("Follow the guide")).toBeTruthy();
  expect(document.querySelector(".cast-square")).toBeNull();
});

it("keeps room codes out of the console preview", () => {
  render(<EnterpriseCastingView {...props()} preview />);
  expect(screen.getByText("Room code hidden in preview")).toBeTruthy();
  expect(document.querySelector(".cast-square")).toBeNull();
});

it("shows manual digits with a current QR and conceals both on expiry, preview or outage", () => {
  const initial = { ...props(), pairingCode: "0147" };
  const view = render(<EnterpriseCastingView {...initial} />);
  expect(screen.getByText("0147")).toBeTruthy();
  view.rerender(<EnterpriseCastingView {...initial} preview />);
  expect(screen.queryByText("0147")).toBeNull();
  view.rerender(<EnterpriseCastingView {...initial} pairingFailed />);
  expect(screen.queryByText("0147")).toBeNull();
  view.rerender(<EnterpriseCastingView {...initial} />);
  tick(60000);
  expect(screen.queryByText("0147")).toBeNull();
});

it("rotates uploaded art and video, skips failed clips and keeps pairing available",()=>{
  const play=vi.spyOn(HTMLMediaElement.prototype,"play").mockResolvedValue();
  const config = {...data,castProgram:{heading:"Your screen",format:"cinema" as const,slides:[
    {url:"/media/files/photo1",type:"IMAGE" as const,seconds:4},
    {url:"/media/files/movie2",type:"VIDEO" as const,seconds:10}]}};
  const {container,rerender}=render(<EnterpriseCastingView {...props()} data={config}/>);
  expect(screen.getByText("Your screen")).toBeTruthy();
  expect(container.querySelector(".cast-reel img")?.getAttribute("src")).toContain("photo1");
  tick(4000);
  const clip=container.querySelector("video")!;
  expect(clip.muted).toBe(true);
  expect(play).toHaveBeenCalled();
  fireEvent.error(clip);
  expect(container.querySelector(".cast-reel img")).toBeTruthy();
  fireEvent.error(container.querySelector(".cast-reel img")!);
  expect(container.querySelector(".cast-reel")).toBeNull();
  expect(screen.getByLabelText("Enlarge pairing code")).toBeTruthy();
  rerender(<EnterpriseCastingView {...props()} data={{...config,castProgram:{...config.castProgram,format:"banner"}}}/>);
  expect(container.querySelector(".cast-reel.banner")).toBeTruthy();
  play.mockRestore();
});

it("offers a cancellable TV remote reset bound to the current code, never in preview", async () => {
  const resetCasting = vi.fn().mockResolvedValue(null);
  const initial = { ...props(), resetCasting };
  const view = render(<EnterpriseCastingView {...initial} preview />);
  expect(screen.queryByText("Reset casting")).toBeNull();
  view.rerender(<EnterpriseCastingView {...initial} />);
  fireEvent.click(screen.getByText("Reset casting"));
  expect(document.activeElement).toBe(screen.getByText("Keep access"));
  fireEvent.keyDown(window,{key:"Escape"});
  expect(resetCasting).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Reset casting"));
  fireEvent.keyDown(window,{key:"ArrowRight"});
  await act(async () => { fireEvent.keyDown(window,{key:"Enter"}); });
  expect(resetCasting).toHaveBeenCalledTimes(1);
  expect(resetCasting).toHaveBeenCalledWith(initial.expiresAt);
  expect(screen.getByText(/Access cleared/)).toBeTruthy();
});
it("abandons a reset confirmation if a new code arrives", () => {
  const resetCasting = vi.fn();
  const view = render(<EnterpriseCastingView {...props()} resetCasting={resetCasting} />);
  fireEvent.click(screen.getByText("Reset casting"));
  tick(1000);
  view.rerender(<EnterpriseCastingView {...props()} resetCasting={resetCasting} />);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(resetCasting).not.toHaveBeenCalled();
});
