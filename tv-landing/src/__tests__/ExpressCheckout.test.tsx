import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ExpressCheckout } from "../guest/ExpressCheckout";
import { ready, setGuest } from "../i18n";
import words from "../i18n/words";

const english = words.trim().split("\n").map((l) => l.split(" | ")).filter((l) => l[0] !== l[1]).map((l) => l[0]);
const expiresAt = new Date(Date.now() + 600_000).toISOString();

it("speaks the guest's language in every state", async () => {
  setGuest("s", "de"); await ready();
  const seen = (state: "OPEN" | "PENDING" | "PAID", ends = expiresAt) => {
    const { container, unmount } = render(<ExpressCheckout bill={{ amountCents: 1250, currency: "EUR", state, expiresAt: ends, url: "https://pay.test/x" }} clockOffsetMs={0} />);
    const texts = [...container.querySelectorAll("h2, p, span, button")].map((e) => e.textContent!.replace("  →", ""));
    if (state === "OPEN" && ends === expiresAt) { fireEvent.click(screen.getByRole("button")); texts.push(...[...container.querySelectorAll("p, button, span")].map((e) => e.textContent!)); }
    unmount(); return texts;
  };
  const all = [...seen("OPEN"), ...seen("PENDING"), ...seen("PAID"), ...seen("OPEN", new Date(0).toISOString())];
  expect(all).toContain("Code ausblenden"); expect(all.join()).toMatch(/Gültig für (10:00|9:5\d)/);
  expect(all.filter((t) => english.includes(t))).toEqual([]);
});
