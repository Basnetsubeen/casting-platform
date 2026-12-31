// Copy of the payload shapes in backend/src/tv (resolve.ts, schema.ts, store.ts); dates arrive as ISO strings.
export type TileType = "cast" | "menus" | "services" | "events" | "page" | "gallery" | "wifi" | "weather" | "videos" | "music" | "documents" | "iptv" | "guest-services" | "films" | "phone";

export type ThemeJson = {
  scene?: "auto" | "day" | "dusk" | "plain";
  dayStart?: number;
  duskStart?: number;
  motion?: boolean;
  idleClock?: boolean;
  idleSeconds?: 0 | 30 | 60 | 120 | 300;
  colors: { primary: string; secondary: string; tertiary: string; quaternary: string; text: string };
  backgroundImageUrl?: string | null;
  logoUrl?: string | null;
  backgroundVideoId?: string | null;
  font: "classic" | "modern" | "rounded";
  tileStyle: "rounded" | "square" | "pill";
};

export type PublicMenuItem = { id: string; menuId: string; name: string; description: string | null; price: string | null; priceCents?: number | null; imageUrl: string | null; sortOrder: number; isAvailable: boolean };
export type PublicMenu = { id: string; name: string; description: string | null; category: string; isActive: boolean; sortOrder: number; ordering?: boolean; minibar?: boolean; open?: boolean; opensAt?: number | null; closesAt?: number | null; readyMinutes?: number; items: PublicMenuItem[] };
export type PublicService = { id: string; name: string; description: string | null; category: string; phoneNumber: string | null; email: string | null; hours: string | null; iconUrl: string | null; isActive: boolean; sortOrder: number };
export type PublicEvent = { id: string; title: string; description: string | null; type: string; startTime: string; endTime: string | null; date: string | null; location: string | null; isActive: boolean };
export type PublicPage = { id: string; title: string; slug: string; backgroundColor: string | null; textColor: string | null; isActive: boolean; sortOrder: number };
export type PublicMedia = { id: string; title: string; description: string | null; url: string; type: string; category: string; isActive: boolean; sortOrder: number; posterUrl: string | null };
export type PublicPlaylist = { id: string; name: string; kind: "VIDEO" | "AUDIO"; items: PublicMedia[] };
export type PublicAnnouncement = { id: string; updatedAt?: string; title: string; message: string; priority: string; isActive: boolean; startDate: string | null; endDate: string | null; backgroundColor: string | null; textColor: string | null; /** The kind of tile it opens. */ tile?: string | null; imageUrl?: string | null };

export type HomeTile = { id: string; type: TileType; label: string; icon: string; highlight: boolean; items: unknown[]; wifi?: { networkName: string; note?: string } };
export type TvHome = { delivery?: {ref:string;revision:number;landingId:string|null}; landing?: {title:string;subtitle:string;art:'skyline'|'property'}; className: string; theme: ThemeJson; showWelcome: boolean; showClock: boolean; showWeather: boolean; liveTv: "lg-native" | "appliance-hls" | "off"; language?: string; announcements: PublicAnnouncement[]; tiles: HomeTile[] };

export type IptvChannel = { id: string; number: number; name: string; kind: "TV" | "RADIO"; category?: string | null; source: string; backupSource: string | null; preferred: "primary" | "backup"; signalId?: string; switchTo?: "primary" | "backup"; /** Needs the PIN before it opens. */ locked?: boolean };
export type IptvProgramme = { startsAt: string; endsAt: string; title: string; description: string | null };
export type IptvGuide = Record<string, IptvProgramme[]>;
