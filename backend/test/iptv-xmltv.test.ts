import { expect, it } from "vitest";
import { parseXmltv, XmltvError } from "../src/iptv/xmltv.js";

const prog = (attrs: string, inner = "<title>News</title>") => `<?xml version="1.0"?><tv><programme ${attrs}>${inner}</programme></tv>`;

it("xmltv: parses programmes", () => {
  const rows = parseXmltv(prog('start="20261212180000 +0000" stop="20261212190000 +0000" channel="bbc1.uk"', '<title lang="en">News &amp; Weather</title><desc>Headlines</desc>'));
  expect(rows).toEqual([{ guideId: "bbc1.uk", startsAt: new Date("2026-12-12T18:00:00Z"), endsAt: new Date("2026-12-12T19:00:00Z"), title: "News & Weather", description: "Headlines" }]);
});

it("xmltv: applies offsets, accepts missing seconds, and a single programme or no desc", () => {
  const [row] = parseXmltv(prog('start="202612121800 +1100" stop="202612121900 +1100" channel="a"'));
  expect(row.startsAt).toEqual(new Date("2026-12-12T07:00:00Z"));
  expect(row.description).toBeNull();
});

it("xmltv: rejects bad input with a message", () => {
  const bad = (xml: string) => { try { parseXmltv(xml); } catch (e) { expect(e).toBeInstanceOf(XmltvError); return (e as Error).message; } throw new Error("did not throw"); };
  expect(bad('<!DOCTYPE tv [<!ENTITY x "y">]><tv/>')).toBe("The guide file can't contain a DOCTYPE.");
  expect(bad(prog('start="20261212180000" stop="20261212190000 +0000" channel="a"'))).toBe("Programme times need a UTC offset.");
  expect(bad(prog('start="soon +0000" stop="20261212190000 +0000" channel="a"'))).toBe("Programme times must look like 20261212180000 +0000.");
  expect(bad(prog('start="20261212180000 +0000" stop="20261214180000 +0000" channel="a"'))).toBe("Each programme must last more than zero and at most 24 hours.");
  expect(bad("<tv></tv>")).toBe("The guide file has no programmes.");
  expect(bad("not xml")).toBe("The guide file has no programmes.");
});
