import { expect, it } from "vitest";
import { parseXmltv, XmltvError } from "../src/iptv/xmltv.js";

const prog = (attrs: string, inner = "<title>News</title>") => `<?xml version="1.0"?><tv><programme ${attrs}>${inner}</programme></tv>`;

it("xmltv: parses programmes", () => {
  const { rows } = parseXmltv(prog('start="20261212180000 +0000" stop="20261212190000 +0000" channel="bbc1.uk"', '<title lang="en">News &amp; Weather</title><desc>Headlines</desc>'));
  expect(rows).toEqual([{ guideId: "bbc1.uk", startsAt: new Date("2026-12-12T18:00:00Z"), endsAt: new Date("2026-12-12T19:00:00Z"), title: "News & Weather", description: "Headlines" }]);
});

it("xmltv: applies offsets and accepts missing seconds", () => {
  const { rows: [row] } = parseXmltv(prog('start="202612121800 +1100" stop="202612121900 +1100" channel="a"'));
  expect(row.startsAt).toEqual(new Date("2026-12-12T07:00:00Z"));
  expect(row.description).toBeNull();
});

it("xmltv: decodes numeric character references", () => {
  expect(parseXmltv(prog('start="20261212180000 +0000" stop="20261212190000 +0000" channel="a"', "<title>Caf&#233; &#x26; Bar &#xD800;</title>")).rows[0].title).toBe("Café & Bar &#xD800;");
});

it("xmltv: skips bad programmes and reports their channels", () => {
  const ok = 'start="20261212180000 +0000" stop="20261212190000 +0000"';
  const xml = `<tv><programme ${ok} channel="a"><title>T</title></programme>
    <programme start="20261212180000 +0000" stop="20261212180000 +0000" channel="b"><title>Zero</title></programme>
    <programme start="20261212180000" stop="20261212190000 +0000" channel="b"><title>No offset</title></programme>
    <programme ${ok} channel="b"></programme>
    <programme start="20261212180000 +0000" channel="b"><title>No stop</title></programme></tv>`;
  const out = parseXmltv(xml);
  expect(out.rows).toHaveLength(1);
  expect(out.invalid).toEqual([
    { guideId: "b", reason: "Each programme must last more than zero and at most 24 hours." },
    { guideId: "b", reason: "Programme times need a UTC offset." },
    { guideId: "b", reason: "Every programme needs a channel and a title." },
    { guideId: "b", reason: "Programme times must look like 20261212180000 +0000." },
  ]);
});

it("xmltv: accepts a plain DOCTYPE, refuses internal subsets and entities", () => {
  const body = prog('start="20261212180000 +0000" stop="20261212190000 +0000" channel="a"');
  expect(parseXmltv(`<!DOCTYPE tv SYSTEM "xmltv.dtd">${body}`).rows).toHaveLength(1);
  const msg = "The guide file can't define its own DOCTYPE or entities.";
  expect(() => parseXmltv(`<!DOCTYPE tv [<!ENTITY x "y">]>${body}`)).toThrow(msg);
  expect(() => parseXmltv(`<!DOCTYPE tv [ ]>${body}`)).toThrow(msg);
  expect(() => parseXmltv(`${body}<!ENTITY x "y">`)).toThrow(msg);
  expect(() => parseXmltv(`<!DOCTYPE tv SYSTEM "a[b].dtd">${body}`)).toThrow(XmltvError);
});

it("xmltv: still refuses empty or invalid files", () => {
  expect(() => parseXmltv("<tv></tv>")).toThrow("The guide file has no programmes.");
  expect(() => parseXmltv("not xml")).toThrow("The guide file has no programmes.");
});
