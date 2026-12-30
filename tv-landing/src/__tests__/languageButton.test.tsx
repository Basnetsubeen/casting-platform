// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { language, ready, setGuest, setHotel, t, useLanguage } from "../i18n";
import { LanguageButton } from "../views/LanguageButton";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function Page() { useLanguage(); return <><p>{t("Close")}</p><LanguageButton /></>; }
const press = (key: string) => act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); await ready(); });

it("changes the screen with only the remote, and hands the focus back", async () => {
  localStorage.clear(); setGuest("stay-1", null); setHotel("en");
  document.body.innerHTML = "<div id=r></div>";
  const root = createRoot(document.getElementById("r")!);
  await act(async () => root.render(<Page />));
  const button = document.querySelector<HTMLButtonElement>(".tv-cta")!;
  expect(button.textContent).toContain("English");
  let leaked = 0; const spy = () => { leaked++; }; window.addEventListener("keydown", spy);
  await act(async () => { button.focus(); button.click(); });
  expect(document.querySelector("[role=dialog]")).toBeTruthy();
  expect(document.activeElement?.getAttribute("lang")).toBe("en");
  await press("ArrowRight"); await press("Enter");
  expect(language()).toBe("de");
  expect(document.querySelector("p")!.textContent).toBe("Schließen");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(document.activeElement).toBe(button);
  await act(async () => button.click());
  await press("Escape");
  expect(document.querySelector("[role=dialog]")).toBeNull();
  // The home screen behind must not move.
  expect(leaked).toBe(0);
  window.removeEventListener("keydown", spy);
  await act(async () => root.unmount());
});
