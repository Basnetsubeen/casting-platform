import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IptvView } from "../views/IptvView";
import type { HomeTile, ThemeJson } from "../types/tvHome";

const tile: HomeTile = { type: "iptv", id: "live", label: "Live", items: [], highlight: false, icon: "iptv" };
const theme: ThemeJson = {
  font: "modern",
  tileStyle: "pill",
  colors: {
    primary: "#123456",
    secondary: "#222222",
    tertiary: "#333333",
    quaternary: "#444444",
    text: "#ffffff",
  },
};
const tuner = { tune: vi.fn(), stop: vi.fn(), subscribe: () => () => {} };
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("only exposes the published Cast shortcut and preserves room and TV via the remote", async () => {
  const request = vi.fn(
    async (path: string) =>
      new Response(
        JSON.stringify(path.includes("/guide") ? {} : [{ number: 5, id: "abc", name: "News", kind: "TV" }]),
      ),
  );
  vi.stubGlobal("fetch", request);
  const props = { tile, theme, roomNumber: "2 B", tv: "tv/1", tuner };
  const view = render(<IptvView {...props} />);
  const channel = await screen.findByRole("button", { name: /News/ });
  for (const endpoint of ["channels", "guide"]) {
    expect(request.mock.calls.some(([url]) => url.endsWith("/api/iptv/" + endpoint + "?room=2%20B&tv=tv%2F1"))).toBe(true);
  }
  expect(screen.queryByText("Cast to this TV")).toBeNull();
  view.rerender(<IptvView {...props} castTile={{ ...tile, type: "cast" }} />);
  const link = screen.getByRole("link", { name: "Cast to this TV" });
  expect(link.getAttribute("href")).toBe("?room=2%20B&tv=tv%2F1");
  expect(link.querySelector("svg")).toBeTruthy();
  const click = vi.fn((e: Event) => e.preventDefault());
  link.addEventListener("click", click);
  const key = (key: string) => fireEvent.keyDown(window, { key });
  key("ArrowUp");
  expect(document.activeElement).toBe(link);
  key("Enter");
  expect(click).toHaveBeenCalledOnce();
  expect(tuner.tune).not.toHaveBeenCalled();
  key("ArrowDown");
  expect(document.activeElement).toBe(channel);
});
