import { LIBRARY_APPS, WEB_CATEGORIES } from "./library.js";

/** One app staff can block or allow. `domains` cover their subdomains. `rules` match traffic that shows no name. */
export interface App { id: string; name: string; group: string; note?: string; domains?: string[]; rules?: { proto: "tcp" | "udp" | "ike" | "ssh" | "rdp" | "bittorrent-dht"; match?: string; port?: string }[] }

export const CATALOG: App[] = [
  { id: "netflix", name: "Netflix", group: "Video", domains: ["netflix.com", "netflix.net", "nflxvideo.net", "nflximg.net", "nflxext.com", "nflxso.net"] },
  { id: "youtube", name: "YouTube", group: "Video", domains: ["youtube.com", "youtu.be", "googlevideo.com", "ytimg.com", "youtube-nocookie.com", "youtubei.googleapis.com", "youtube.googleapis.com"] },
  { id: "disney", name: "Disney+", group: "Video", domains: ["disneyplus.com", "disney-plus.net", "dssott.com", "bamgrid.com"] },
  { id: "primevideo", name: "Prime Video", group: "Video", domains: ["primevideo.com", "amazonvideo.com", "aiv-cdn.net", "aiv-delivery.net", "pv-cdn.net"] },
  { id: "twitch", name: "Twitch", group: "Video", domains: ["twitch.tv", "ttvnw.net", "jtvnw.net"] },
  { id: "hulu", name: "Hulu", group: "Video", domains: ["hulu.com", "hulustream.com", "huluim.com"] },
  { id: "max", name: "HBO Max", group: "Video", domains: ["max.com", "hbomax.com", "hbomaxcdn.com"] },
  { id: "spotify", name: "Spotify", group: "Music", domains: ["spotify.com", "scdn.co", "spotifycdn.com", "spotifycdn.net"] },
  { id: "applemusic", name: "Apple Music", group: "Music", domains: ["music.apple.com", "itunes.apple.com"], note: "Also stops the iTunes Store" },
  { id: "facebook", name: "Facebook", group: "Social", domains: ["facebook.com", "facebook.net", "fbcdn.net", "fb.com"], note: "Also affects Instagram and Messenger" },
  { id: "instagram", name: "Instagram", group: "Social", domains: ["instagram.com", "cdninstagram.com"] },
  { id: "tiktok", name: "TikTok", group: "Social", domains: ["tiktok.com", "tiktokv.com", "tiktokcdn.com", "tiktokcdn-us.com", "ttwstatic.com", "byteoversea.com", "ibytedtos.com"] },
  { id: "x", name: "X", group: "Social", domains: ["x.com", "twitter.com", "twimg.com", "t.co"] },
  { id: "snapchat", name: "Snapchat", group: "Social", domains: ["snapchat.com", "sc-cdn.net", "snapkit.com"] },
  { id: "reddit", name: "Reddit", group: "Social", domains: ["reddit.com", "redd.it", "redditmedia.com", "redditstatic.com"] },
  { id: "whatsapp", name: "WhatsApp", group: "Messaging", domains: ["whatsapp.com", "whatsapp.net"] },
  { id: "telegram", name: "Telegram", group: "Messaging", domains: ["telegram.org", "t.me", "telegram.me"], note: "The phone app may still connect" },
  { id: "signal", name: "Signal", group: "Messaging", domains: ["signal.org", "whispersystems.org"] },
  { id: "discord", name: "Discord", group: "Messaging", domains: ["discord.com", "discord.gg", "discordapp.com", "discordapp.net", "discord.media"] },
  { id: "zoom", name: "Zoom", group: "Meetings", domains: ["zoom.us", "zoomgov.com"] },
  { id: "teams", name: "Microsoft Teams", group: "Meetings", domains: ["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft", "skype.com"] },
  { id: "webex", name: "Webex", group: "Meetings", domains: ["webex.com", "wbx2.com"] },
  { id: "microsoft365", name: "Microsoft 365", group: "Work", domains: ["office.com", "office365.com", "office.net", "microsoftonline.com", "sharepoint.com", "outlook.com", "live.com", "cloud.microsoft"] },
  { id: "googleworkspace", name: "Google Workspace", group: "Work", domains: ["mail.google.com", "docs.google.com", "drive.google.com", "meet.google.com", "calendar.google.com", "accounts.google.com"] },
  { id: "steam", name: "Steam", group: "Games", domains: ["steampowered.com", "steamcommunity.com", "steamcontent.com", "steamstatic.com", "steamserver.net"] },
  { id: "playstation", name: "PlayStation", group: "Games", domains: ["playstation.com", "playstation.net", "sonyentertainmentnetwork.com"] },
  { id: "xbox", name: "Xbox", group: "Games", domains: ["xbox.com", "xboxlive.com", "xboxservices.com"] },
  { id: "nintendo", name: "Nintendo", group: "Games", domains: ["nintendo.com", "nintendo.net"] },
  { id: "epicgames", name: "Epic Games and Fortnite", group: "Games", domains: ["epicgames.com", "epicgames.dev", "fortnite.com", "unrealengine.com"] },
  { id: "roblox", name: "Roblox", group: "Games", domains: ["roblox.com", "rbxcdn.com"] },
  { id: "dropbox", name: "Dropbox", group: "File sharing", domains: ["dropbox.com", "dropboxapi.com", "dropboxusercontent.com"] },
  { id: "mega", name: "MEGA", group: "File sharing", domains: ["mega.nz", "mega.io", "mega.co.nz"] },
  { id: "wetransfer", name: "WeTransfer", group: "File sharing", domains: ["wetransfer.com", "we.tl"] },
  { id: "bittorrent", name: "BitTorrent", group: "File sharing", rules: [
    { proto: "bittorrent-dht" }, { proto: "tcp", match: 'flow:established; content:"|13|BitTorrent protocol"; startswith;' }] },
  { id: "teamviewer", name: "TeamViewer", group: "Remote control", domains: ["teamviewer.com"], rules: [{ proto: "tcp", port: "5938", match: "flow:to_server;" }] },
  { id: "anydesk", name: "AnyDesk", group: "Remote control", domains: ["anydesk.com"] },
  { id: "rdp", name: "Windows Remote Desktop", group: "Remote control", rules: [{ proto: "rdp" }] },
  { id: "ssh", name: "SSH", group: "Remote control", rules: [{ proto: "ssh" }] },
  { id: "hiddendns", name: "Encrypted DNS", group: "Hidden traffic", note: "Lets a device hide the names it looks up", rules: [{ proto: "tcp", port: "853", match: "flow:to_server;" }, { proto: "udp", port: "853", match: "flow:to_server;" }],
    domains: ["dns.google", "cloudflare-dns.com", "one.one.one.one", "dns.quad9.net", "doh.opendns.com", "dns.nextdns.io", "dns.adguard-dns.com", "mask.icloud.com", "mask-h2.icloud.com"] },
  { id: "wireguard", name: "WireGuard VPN", group: "Hidden traffic", rules: [{ proto: "udp", match: 'flow:to_server; dsize:148; content:"|01 00 00 00|"; startswith;' }] },
  { id: "openvpn", name: "OpenVPN", group: "Hidden traffic", rules: [{ proto: "udp", port: "1194", match: "flow:to_server;" }, { proto: "tcp", port: "1194", match: "flow:to_server;" }] },
  { id: "ipsec", name: "IPsec VPN", group: "Hidden traffic", note: "Also stops Wi-Fi calling on phones", rules: [{ proto: "ike" }, { proto: "udp", port: "4500", match: "flow:to_server;" }] },
  { id: "vpnapps", name: "Popular VPN apps", group: "Hidden traffic", domains: ["nordvpn.com", "expressvpn.com", "surfshark.com", "protonvpn.com", "mullvad.net", "windscribe.com", "tunnelbear.com", "privateinternetaccess.com", "cyberghostvpn.com"] },
];

/** More apps, known by their names only. Kept apart so the short list above stays the one staff see first. */
export const LIBRARY = LIBRARY_APPS.map((a) => ({ ...a, domains: a.domains.split(" ") }));
export const WEB = WEB_CATEGORIES.map((c) => ({ ...c, domains: c.domains.split(" ") }));
export const APPS: App[] = [...CATALOG, ...LIBRARY];
export const APP_IDS = new Set(APPS.map((a) => a.id));
export const WEB_IDS = new Set(WEB.map((c) => c.id));
// The short list wins where both know a name.
const owners = new Map([...APPS].reverse().flatMap((a) => (a.domains ?? []).map((d) => [d, a.id] as const)));
/** The app a website name belongs to. */
export function appOf(name: string) {
  const parts = name.toLowerCase().split(".");
  for (let i = 0; i < parts.length - 1; i++) { const id = owners.get(parts.slice(i).join(".")); if (id) return id; }
}

/** Phones and laptops say "no internet" when these fail, so an allow-only network always reaches them. */
export const ALWAYS_ALLOWED = ["captive.apple.com", "connectivitycheck.gstatic.com", "connectivitycheck.android.com", "clients3.google.com", "www.msftconnecttest.com", "www.msftncsi.com", "detectportal.firefox.com"];
