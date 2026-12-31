import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TileViewProps } from "../components/TileFrame";
import { PhoneCallsView } from "../guest/PhoneCallsView";

const props = { tile: { id: "p", type: "phone", label: "Phone", icon: "phone", highlight: false, items: [] }, theme: { colors: {}, font: "modern", tileStyle: "rounded" }, roomNumber: "201", tv: null } as unknown as TileViewProps;
const ready = { on: true, stay: "s1", system: "3cx", name: "", link: "https://pbx.example.com/a", own: true, number: "1201", calls: "international", note: "Calls abroad go on the bill.", numbers: [{ label: "Reception", number: "9" }] };
function serve(phone: object, stay: string | null = "s1") {
  localStorage.setItem("roomTvToken", "c".repeat(64));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes("/api/tv/phone") ? phone
    : { room: "201", now: new Date().toISOString(), occupied: !!stay, stay, options: [], requests: [], messages: [], wakeUp: null, survey: null }), { status: 200 })));
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

it("shows the code, the room's number and who to call", async () => {
  serve(ready); render(<PhoneCallsView {...props} />);
  expect(await screen.findByRole("img", { name: "Code to call from your phone" })).toBeTruthy();
  for (const text of [/the 3CX app.*abroad/, "Your number here: 1201", "Reception", "9", "Calls abroad go on the bill.", /In an emergency/]) expect(screen.getByText(text)).toBeTruthy();
});
it("never shows a code from another stay, or while the hotel has it switched off", async () => {
  serve({ ...ready, stay: "s0" }); render(<PhoneCallsView {...props} />);
  await screen.findByText(/aren’t available/); expect(screen.queryByRole("img", { name: /Code to call/ })).toBeNull();
  cleanup(); serve({ on: false }); render(<PhoneCallsView {...props} />); await waitFor(() => expect(screen.getByText(/aren’t available/)).toBeTruthy());
});
