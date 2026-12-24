// Builds src/library.ts, and the console's copy without the names, from the v2fly domain list (MIT licence): apps with their names, and web categories.
//   node scripts/library.mjs [commit]
// Read the change before you commit it: a wrong entry blocks a website in every hotel that uses its category.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const COMMIT = process.argv[2] ?? "b5a7d40b2d852bd5021a053bd6149c6c6a0db18c";
const get = async (url) => { const r = await fetch(url); if (!r.ok) throw Error(`${url} answered ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
const dir = mkdtempSync(join(tmpdir(), "library-"));
writeFileSync(join(dir, "list.tgz"), await get(`https://codeload.github.com/v2fly/domain-list-community/tar.gz/${COMMIT}`));
execFileSync("tar", ["xzf", "list.tgz", "--strip-components=1"], { cwd: dir });

const files = new Map();
const read = (file) => {
  if (files.has(file)) return files.get(file);
  const path = join(dir, "data", file), rows = existsSync(path) ? readFileSync(path, "utf8").split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean).map((l) => {
    const [value, ...marks] = l.split(/\s+/), cut = value.indexOf(":");
    return { kind: cut < 0 ? "domain" : value.slice(0, cut), value: value.slice(cut + 1).toLowerCase(), marks: marks.filter((m) => m[0] === "@").map((m) => m.slice(1)) };
  }) : [];
  files.set(file, rows);
  return rows;
};
const VALID = /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
/** Every name in a file and the files it includes. `include:x @ads` takes only the entries marked so, `@-ads` the rest. */
const names = (file, seen = new Set()) => {
  if (seen.has(file)) return [];
  const inside = new Set(seen).add(file);
  return read(file).flatMap((r) => {
    if (r.kind === "domain" || r.kind === "full") return [{ name: r.value, marks: r.marks }];
    if (r.kind !== "include") return [];
    const want = r.marks.filter((m) => m[0] !== "-"), not = r.marks.filter((m) => m[0] === "-").map((m) => m.slice(1));
    return names(r.value, inside).filter((e) => want.every((m) => e.marks.includes(m)) && !not.some((m) => e.marks.includes(m)));
  });
};
const included = (file, seen = new Set()) => {
  if (!seen.has(file)) { seen.add(file); for (const r of read(file)) if (r.kind === "include" && !r.marks.length) included(r.value, seen); }
  return seen;
};
/** `example.com` already covers `a.example.com`. */
const shortest = (list) => { const all = new Set(list); return [...all].filter((n) => !n.split(".").some((_, i, p) => i > 0 && all.has(p.slice(i).join(".")))).sort(); };
const clean = (rows) => shortest(rows.map((r) => r.name).filter((n) => n.length <= 253 && VALID.test(n)));

// First match wins, so an app has one group.
const GROUPS = [["Artificial intelligence", ["category-ai-!cn"]], ["Games", ["category-games-!cn"]], ["Social", ["category-social-media-!cn"]], ["Messaging", ["category-communication", "category-voip"]],
  ["Digital money", ["category-cryptocurrency"]], ["Banks and payments", ["category-finance"]], ["Hidden traffic", ["category-vpnservices", "category-proxy-tunnels", "category-anticensorship"]],
  ["File sharing", ["category-netdisk-!cn"]], ["Shopping and travel", ["category-ecommerce"]], ["Forums", ["category-forums"]], ["News", ["category-media", "category-tech-media"]],
  ["Video and music", ["category-entertainment"]], ["Security tools", ["category-antivirus", "category-password-management"]], ["Software and developers", ["category-dev", "category-browser-!cn"]],
  ["Study and research", ["category-scholar-!cn"]], ["Internet services", ["category-ddns", "category-urlshortner", "category-web-archive", "category-speedtest", "category-android-app-download"]]];
/** Already in catalog.ts, or a holding company whose names belong to many unrelated services. */
const SKIP = /^(?:category-|geolocation-|tld-|cn$|private$|(?:haveibeenpwned|citizenlab|greatfire|liveperson)$)|-cn$|-ads$|-ru$|porn|@/;
const OWN = new Set("netflix youtube disney primevideo twitch hulu hbo spotify applemusic facebook instagram tiktok twitter snap snapchat reddit whatsapp telegram signal discord zoom teams microsoft webex microsoft365 google steam playstation xbox nintendo epicgames roblox dropbox mega wetransfer teamviewer anydesk nordvpn expressvpn surfshark protonvpn mullvad amazon apple aws alphabet meta tencent bytedance alibaba yandex sony".split(" "));
const NAMES = { openai: "ChatGPT and OpenAI", anthropic: "Claude", "google-deepmind": "Google Gemini", xai: "Grok", "github-copilot": "GitHub Copilot", huggingface: "Hugging Face", ea: "EA", bbc: "BBC", cnn: "CNN", nytimes: "New York Times", wsj: "Wall Street Journal", paypal: "PayPal", ebay: "eBay", github: "GitHub", gitlab: "GitLab", linkedin: "LinkedIn", vk: "VK", ok: "Odnoklassniki", ups: "UPS", hsbc: "HSBC", ibm: "IBM", ieee: "IEEE", npmjs: "npm", stackexchange: "Stack Overflow", soundcloud: "SoundCloud", deviantart: "DeviantArt", imdb: "IMDb", tidal: "TIDAL", dazn: "DAZN", espn: "ESPN", nbc: "NBC", abc: "ABC", cbs: "CBS", fox: "FOX", pbs: "PBS", noip: "No-IP", gog: "GOG", ubisoft: "Ubisoft", torproject: "Tor", tailscale: "Tailscale", duckduckgo: "DuckDuckGo", bitwarden: "Bitwarden", lastpass: "LastPass", eset: "ESET", ign: "IGN", itiger: "Tiger Brokers", ibkr: "Interactive Brokers", booking: "Booking.com", airbnb: "Airbnb", bestbuy: "Best Buy", tvb: "TVB", viu: "Viu", iqiyi: "iQIYI", bilibili2: "Bilibili (outside China)", "activision-blizzard": "Activision Blizzard", deepl: "DeepL", aljazeera: "Al Jazeera", okx: "OKX", onedrive: "OneDrive", protonmail: "Proton Mail", jetbrains: "JetBrains", "tesla": "Tesla" };
const title = (id) => NAMES[id] ?? id.replace(/-(?:!cn|global|intl)$/, "").split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

const apps = [], taken = new Set();
for (const [group, sources] of GROUPS)
  for (const source of sources)
    for (const file of included(source)) {
      if (SKIP.test(file) || OWN.has(file) || taken.has(file) || !/^[a-z0-9-]{2,40}$/.test(file)) continue;
      // Large companies' files mix unrelated services, so blocking one would break others.
      const domains = clean(names(file).filter((e) => !e.marks.includes("ads")));
      if (!domains.length || domains.length > 60) continue;
      taken.add(file);
      apps.push({ id: file, name: title(file), group, domains });
    }

const CATEGORIES = [["adult", "Adult", "Pornography and other adult sites", ["category-porn"]], ["ads", "Ads and trackers", "Advertising networks and usage tracking. Some free apps stop working", ["category-ads-all"]],
  ["ai", "Artificial intelligence", "Chat assistants and image makers", ["category-ai-!cn"]], ["games", "Games", "Game stores and online games", ["category-games-!cn"]], ["social", "Social networks", "", ["category-social-media-!cn"]],
  ["messaging", "Messaging", "", ["category-communication"]], ["media", "News and media", "", ["category-media"]], ["entertainment", "Video, music and entertainment", "Includes Netflix, YouTube and other apps guests cast from", ["category-entertainment"]],
  ["shopping", "Shopping", "", ["category-ecommerce"]], ["forums", "Forums", "", ["category-forums"]], ["crypto", "Digital money", "Exchanges and wallets", ["category-cryptocurrency"]], ["finance", "Banks and payments", "", ["category-finance"]],
  ["vpn", "VPN and hidden traffic", "VPN providers, tunnels and Tor", ["category-vpnservices", "category-proxy-tunnels", "category-anticensorship"]], ["doh", "Encrypted DNS", "Servers that hide the names a device looks up", ["category-doh"]],
  ["torrents", "Torrent sites", "Trackers and private torrent sites", ["category-public-tracker", "category-pt"]], ["storage", "File storage", "", ["category-netdisk-!cn"]], ["ddns", "Changing addresses", "Free names that point to home connections. Malware often uses them", ["category-ddns"]],
  ["shorteners", "Short links", "Hide where a link goes", ["category-urlshortner"]], ["downloads", "Android apps outside the store", "", ["category-android-app-download"]], ["developers", "Software and developers", "", ["category-dev"]], ["novels", "Online novels", "", ["category-novel"]]];
const categories = CATEGORIES.map(([id, name, note, sources]) => ({ id, name, note, domains: clean(sources.flatMap((s) => names(s))) }));
const rows = (list) => "[\n" + list.map((v) => "  " + JSON.stringify({ ...v, domains: v.domains.join(" ") }) + ",\n").join("") + "]";
writeFileSync(new URL("../src/library.ts", import.meta.url), `// Made by scripts/library.mjs from https://github.com/v2fly/domain-list-community at ${COMMIT}.
// MIT License, Copyright (c) 2018-2019 V2Ray. See THIRD_PARTY_NOTICES.md. Names are separated by spaces.
interface Entry { id: string; name: string; domains: string }
export const LIBRARY_APPS: (Entry & { group: string })[] = ${rows(apps)};
export const WEB_CATEGORIES: (Entry & { note: string })[] = ${rows(categories)};
`);
const short = ({ id, name, group, note, domains }) => ({ id, name, ...(group ? { group } : { note, size: domains.length }) });
writeFileSync(new URL("../../cms/app/lib/app-library.json", import.meta.url), JSON.stringify({ apps: apps.map(short), categories: categories.map(short) }).replaceAll('{"id"', '\n{"id"') + "\n");
console.log(apps.length, "apps with", apps.reduce((n, a) => n + a.domains.length, 0), "names");
for (const c of categories) console.log(c.id.padEnd(14), c.domains.length);
