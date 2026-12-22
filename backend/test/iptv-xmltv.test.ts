import { expect, it } from "vitest";
import { decodeXmltv, parseXmltv, XmltvError } from "../src/iptv/xmltv.js";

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

it("xmltv: decodes the file by its declared encoding", () => {
  const body = '<tv><programme start="20261212180000 +0000" stop="20261212190000 +0000" channel="a"><title>Café Noël</title></programme></tv>';
  const latin1 = Buffer.from(`<?xml version="1.0" encoding="ISO-8859-1"?>\n${body}`, "latin1");
  expect(parseXmltv(decodeXmltv(latin1)).rows[0].title).toBe("Café Noël");
  const cp1252 = Buffer.concat([Buffer.from("<?xml version='1.0' encoding='windows-1252'?><tv><programme start=\"20261212180000 +0000\" stop=\"20261212190000 +0000\" channel=\"a\"><title>Price "), Buffer.from([0x80]), Buffer.from("5</title></programme></tv>")]);
  expect(parseXmltv(decodeXmltv(cp1252)).rows[0].title).toBe("Price €5");
  expect(decodeXmltv(Buffer.from(`﻿<?xml version="1.0" encoding="UTF-8"?>${body}`))).toBe(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
  expect(decodeXmltv(Buffer.from(body))).toBe(body);
  expect(() => decodeXmltv(Buffer.from(`<?xml version="1.0" encoding="EBCDIC-XYZ"?>${body}`))).toThrow("The guide file uses an encoding we can't read (EBCDIC-XYZ). Save it as UTF-8.");
  expect(() => decodeXmltv(Buffer.from([0x3c, 0x74, 0x76, 0x3e, 0xe9, 0x3c]))).toThrow("The guide file isn't valid UTF-8. Save it as UTF-8 or declare its encoding.");
});

it("xmltv: deeply nested junk is refused as invalid, not a crash", () => {
  const xml = "<tv>" + "<a>".repeat(100_000) + "</a>".repeat(100_000) + "</tv>";
  expect(() => parseXmltv(xml)).toThrow(XmltvError);
});

it("rejects calendar rollover and invalid UTC offsets before import", () => {
  for (const start of ["202602301800 +0000", "202603021800 +0060", "202603021800 +1401"]) {
    const parsed = parseXmltv(prog(`start="${start}" stop="202603021900 +0000" channel="a"`));
    expect(parsed.rows).toHaveLength(0);
    expect(parsed.invalid[0].reason).toContain("Programme times");
  }
});
