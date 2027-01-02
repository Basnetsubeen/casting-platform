import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PhoneCode } from "../guest/PhoneCode";
import type { LandingPageData } from "../types/landing";

let body: object = {};
vi.mock("../guest/useRoomState", () => ({ useRoomState: () => ({ paired: true, state: { stay: "s", occupied: true } }) }));
vi.mock("../guest/roomTv", () => ({ roomFetch: async () => new Response(JSON.stringify(body)) }));
const show = () => act(async () => { render(<PhoneCode landing={{ pairingSiteHost: "tv.example.com" } as LandingPageData} />); });
afterEach(cleanup);

it("shows a code while the hotel allows it, and nothing otherwise", async () => {
  body = { on: true, code: "c".repeat(22) };
  await show();
  expect(screen.getByRole("img", { name: "Code for your phone" })).toBeTruthy();
  for (body of [{ on: false }, { on: true, code: null }]) { cleanup(); await show(); expect(screen.queryByRole("img")).toBeNull(); }
});
