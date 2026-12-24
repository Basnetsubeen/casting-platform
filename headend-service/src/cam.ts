import type { Asked } from "./ctl.js";

export type CardMenu =
  | { kind: "menu" | "list"; title: string; lines: string[] }
  | { kind: "question"; title: string; hidden: boolean }
  | { kind: "waiting" };

/** The card's own screen. The engine reports what sort it is in its exit code and prints the text. */
export function readMenu({ code, text }: Asked): CardMenu {
  if (code === 252) return { kind: "waiting" };
  const lines = text.split("\n").map((l) => l.replace(/\p{Cc}/gu, "").trim());
  if (code === 253 || code === 254) return { kind: "question", title: lines[0].slice(0, 200), hidden: code === 253 };
  const list = lines.includes("(0 to cancel)");
  const body = lines.slice(1).filter((l) => l && l !== "(0 to cancel)" && l !== "0 - Cancel").slice(0, 100);
  return { kind: list ? "list" : "menu", title: lines[0].slice(0, 200), lines: body.filter((l) => list || /^\d+ - /.test(l)).map((l) => l.replace(/^\d+ - /, "").slice(0, 200)) };
}
