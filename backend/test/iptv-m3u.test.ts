import { expect, it } from "vitest";
import { m3u } from "../src/iptv/export.js";
import { parseM3u } from "../src/iptv/m3u.js";

it("m3u: common export", () => {
  const { channels, rejected } = parseM3u(`#EXTM3U
#EXTINF:-1 tvg-id="news.hk" tvg-chno="1" group-title="News",News One
udp://@239.1.1.1:1234
#EXTINF:-1 tvg-id="film" tvg-chno="2" group-title="Movies",Film
rtp://239.1.1.2:5000
#EXTINF:-1 tvg-id="jazz" tvg-chno="900" group-title="Radio",Jazz FM
udp://@239.1.1.3:1234
`);
  expect(rejected).toEqual([]);
  expect(channels).toEqual([
    { number: 1, name: "News One", kind: "TV", source: "udp://239.1.1.1:1234", guideId: "news.hk", category: "News" },
    { number: 2, name: "Film", kind: "TV", source: "rtp://239.1.1.2:5000", guideId: "film", category: "Movies" },
    { number: 900, name: "Jazz FM", kind: "RADIO", source: "udp://239.1.1.3:1234", guideId: "jazz" },
  ]);
});

it("m3u: our own export comes back with the same groups", () => {
  const channel = { source: "udp://239.1.1.1:1234", guideId: null };
  const text = m3u([{ ...channel, number: 1, name: "One", kind: "TV", category: "News" }, { ...channel, number: 2, name: "Two", kind: "TV", category: null }, { ...channel, number: 3, name: "Jazz", kind: "RADIO", category: "Music" }]);
  expect(parseM3u(text).channels.map((c) => [c.name, c.kind, c.category])).toEqual([["One", "TV", "News"], ["Two", "TV", undefined], ["Jazz", "RADIO", undefined]]);
});

it("m3u: messy export", () => {
  const text = [
    "﻿#EXTM3U",                                  // 1
    '#EXTINF:-1 tvg-chno="5",Five',                   // 2
    "udp://@239.1.1.5:1234",                          // 3
    "#EXTINF:-1,No number",                            // 4
    "udp://@239.1.1.6:1234",                          // 5 -> position 2
    '#EXTINF:-1 tvg-chno="5",Five again',             // 6
    "udp://@239.1.1.7:1234",                          // 7 duplicate
    "#EXTINF:-1,Web",                                 // 8
    "http://example.com/stream.m3u8",                 // 9 not multicast
    "udp://@239.1.1.8:1234",                          // 10 no EXTINF -> position 4
    '#EXTINF:-1 tvg-chno="12000",Huge',               // 11
    "udp://@239.1.1.9:1234",                          // 12
  ].join("\r\n");
  const { channels, rejected } = parseM3u(text);
  expect(channels.map((c) => [c.number, c.name, c.source])).toEqual([
    [5, "Five", "udp://239.1.1.5:1234"],
    [2, "No number", "udp://239.1.1.6:1234"],
    [4, "Channel 4", "udp://239.1.1.8:1234"],
  ]);
  expect(rejected).toEqual([
    { line: 7, text: "udp://@239.1.1.7:1234", reason: "Duplicate channel number 5" },
    { line: 9, text: "http://example.com/stream.m3u8", reason: "Not a multicast udp:// or rtp:// address" },
    { line: 12, text: "udp://@239.1.1.9:1234", reason: "Channel number must be 1–9999" },
  ]);
});

it("m3u: name edge cases", () => {
  const { channels } = parseM3u([
    '#EXTINF:-1 tvg-chno="5"', "udp://@239.1.1.5:1234",
    '#EXTINF:-1 tvg-chno="6" group-title="A,B"', "udp://@239.1.1.6:1234",
    '#EXTINF:-1 tvg-chno="7" group-title="A,B",Real Name', "udp://@239.1.1.7:1234",
  ].join("\n"));
  expect(channels.map((c) => c.name)).toEqual(["Channel 5", "Channel 6", "Real Name"]);
});

it("m3u: more edge cases", () => {
  const long = "📺".repeat(79) + "Xyz";
  const { channels, rejected } = parseM3u([
    '#EXTINF:-1 tvg-chno="1",News, Sport', "udp://@239.1.1.1:1234",       // name keeps its own comma
    '#EXTINF:-1 tvg-chno="2",', "udp://@239.1.1.2:1234",                  // empty name
    `#EXTINF:-1 tvg-chno="3",${long}`, "udp://@239.1.1.3:1234",          // cut to the editor's 80-unit limit, not mid-emoji
    '#EXTINF:-1 tvg-chno="4.5",Half', "udp://@239.1.1.4:1234",            // non-integer number
    '#EXTINF:-1 tvg-chno="6",Dangling',                                    // line 9: no address before the next entry
    '#EXTINF:-1 tvg-chno="7",Seven', "udp://@239.1.1.7:1234",
    '#EXTINF:-1 tvg-chno="8",Last',                                         // line 12: no address at the end
  ].join("\n"));
  expect(channels.map((c) => [c.number, c.name])).toEqual([[1, "News, Sport"], [2, "Channel 2"], [3, "📺".repeat(40)], [7, "Seven"]]);
  expect(rejected).toEqual([
    { line: 8, text: "udp://@239.1.1.4:1234", reason: "Channel number must be 1–9999" },
    { line: 9, text: '#EXTINF:-1 tvg-chno="6",Dangling', reason: "No address after this entry" },
    { line: 12, text: '#EXTINF:-1 tvg-chno="8",Last', reason: "No address after this entry" },
  ]);
});
