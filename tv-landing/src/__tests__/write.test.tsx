// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { choose, ready, setGuest } from "../i18n";
import { useRemoteRows } from "../guest/useRemoteRows";
import { Write } from "../guest/Write";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const press = (...keys: string[]) => act(async () => { for (const key of keys) (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

it("writes a message with only the remote's arrows and OK, or with a real keyboard", async () => {
  setGuest("s", null); choose("de"); await ready();
  const send = vi.fn(), box = document.body.appendChild(document.createElement("div"));
  function Page() {
    const root = useRef<HTMLDivElement>(null), [text, setText] = useState("");
    useRemoteRows(root, () => true);
    return <div ref={root}><Write text={text} setText={setText} onSend={() => send(text)} onClose={() => {}} /></div>;
  }
  const root = createRoot(box);
  await act(async () => root.render(<Page />));
  const said = () => box.querySelector("[role=status]")!.textContent;
  // Focus starts on "q": w, then a on the row below.
  await press("ArrowRight", "Enter"); await press("ArrowLeft"); await press("ArrowDown", "Enter");
  expect(said()).toBe("wa");
  await press("r", "7", "Backspace");
  expect(said()).toBe("war");
  expect([...box.querySelectorAll("button")].map((b) => b.textContent)).toEqual(expect.arrayContaining(["ä", "ß"]));
  await act(async () => [...box.querySelectorAll("button")].find((b) => b.textContent === "Senden")!.click());
  expect(send).toHaveBeenCalledWith("war");
  await act(async () => root.unmount());
});
