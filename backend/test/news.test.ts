import { expect, it } from "vitest";
import { parseNews } from "../src/local-info/news.js";
import { LocalInfo, MemoryLocalInfoStore, DEFAULT_LOCAL_INFO } from "../src/local-info/service.js";

const now = Date.parse("2026-12-30T02:00:00Z");
const feed = (items: string, title = "City Daily") => Buffer.from(`<?xml version="1.0"?><rss><channel><title>${title}</title>${items}</channel></rss>`);
const item = (title: string, date: string) => `<item><title>${title}</title><pubDate>${date}</pubDate></item>`;

it("reads headlines as plain text, newest first, and leaves old ones out", () => {
  expect(parseNews(feed(item("<![CDATA[Ferry &amp; <b>tram</b> strike]]>", "Wed, 30 Dec 2026 00:00:00 GMT") + item("Caf&#233; &amp;quot;opens&amp;quot;", "Wed, 30 Dec 2026 01:00:00 GMT") + item("Last week", "Mon, 21 Dec 2026 01:00:00 GMT") + "<item><title></title></item>"), now)).toEqual([
    { title: 'Café "opens"', source: "City Daily", at: "2026-12-30T01:00:00.000Z" }, { title: "Ferry & tram strike", source: "City Daily", at: "2026-12-30T00:00:00.000Z" }]);
  expect(parseNews(Buffer.from('<feed xmlns="http://www.w3.org/2005/Atom"><title type="text">Region</title><entry><title type="html">Fires out</title><updated>2026-12-29T22:00:00Z</updated></entry></feed>'), now)).toEqual([{ title: "Fires out", source: "Region", at: "2026-12-29T22:00:00.000Z" }]);
  expect(parseNews(Buffer.from("<html><title>Not a feed</title></html>"), now)).toEqual([]);
});

it("stays quick on a feed made to be slow", () => {
  const t = Date.now();
  parseNews(Buffer.from("<item>" + "<title".repeat(60_000)), now); parseNews(Buffer.from("<item><title>" + "<".repeat(400_000)), now);
  expect(Date.now() - t).toBeLessThan(1500);
});

it("keeps one feed when another fails, and nothing once it is old", async () => {
  let at = now, broken = false;
  const good = "https://news.example.com/top.xml", bad = "https://down.example.com/rss";
  const store = new MemoryLocalInfoStore({ ...DEFAULT_LOCAL_INFO, news: [good, bad] });
  const svc = new LocalInfo(store, fetch, [], () => at, async (url) => { if (broken || url === bad) throw new Error("HTTP 500"); return feed(item("Ferry strike", "Wed, 30 Dec 2026 00:00:00 GMT")); });
  await expect(svc.refreshNews()).rejects.toThrow("no headlines from down.example.com");
  expect((await svc.snapshot()).news).toMatchObject([{ title: "Ferry strike" }]);
  broken = true; at += 5 * 3_600_000; await svc.refreshNews().catch(() => undefined);
  expect((await svc.snapshot()).news.length).toBe(1);
  at += 2 * 3_600_000;
  expect((await svc.snapshot()).news).toEqual([]);
  // A feed the hotel removed goes at once.
  at = now; await store.save({ ...DEFAULT_LOCAL_INFO, news: [] });
  expect((await svc.snapshot()).news).toEqual([]);
  expect(await svc.refreshNews()).toBe(false);
});
