import { z } from "zod";
import { PORTAL_FONTS, PORTAL_LAYOUTS, PORTAL_THEMES, LOGO_ALIGNS } from "./wifi.js";

export const kbps = z.number().int().min(100).max(10_000_000);
export const DEVICE_KINDS = ["PRINTER", "PHONE", "SCANNER", "OTHER"] as const;
export const MAX_ALLOWED_DEVICES = 200;
export const allowedDeviceBody = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(DEVICE_KINDS),
  mac: z.string().trim().regex(/^[0-9a-fA-F]{2}([:-][0-9a-fA-F]{2}){5}$/, "Enter a MAC address like aa:bb:cc:dd:ee:ff").transform((m) => m.toLowerCase().replaceAll("-", ":")),
  ip: z.ipv4().nullable().default(null),
  downKbps: kbps,
  upKbps: kbps,
}).strict();
export const planBody = z.object({
  name: z.string().trim().min(1).max(60),
  downKbps: kbps,
  upKbps: kbps,
  maxDevices: z.number().int().min(1).max(20),
  durationMinutes: z.number().int().min(30).max(43_200),
  isFreePlan: z.boolean().optional(),
  active: z.boolean().optional(),
});
const ipv4Number = (ip: string) => ip.split(".").reduce((n, v) => 256 * n + Number(v), 0);
export const networkDesigns = z
  .array(
    z
      .object({
        /** The gateway network this page belongs to. The backend keeps `subnet` in step with it. */
        network: z.string().regex(/^(port[1-6]|vlan[1-9]\d{0,3})$/).optional(),
        subnet: z
          .string()
          .trim()
          .regex(/^[0-9.]{7,15}\/(?:[89]|[12]\d|3[0-2])$/)
          .refine((cidr) => {
            const [ip, prefix] = cidr.split("/");
            return z.ipv4().safeParse(ip).success && ipv4Number(ip) % 2 ** (32 - Number(prefix)) === 0;
          }, "Use an aligned IPv4 network with a prefix from /8 to /32"),
        access: z.enum(["terms", "room", "code"]).optional(),
        headline: z.string().trim().min(1).max(64),
        welcomeText: z.string().trim().max(300),
        networkName: z.string().trim().min(1).max(32),
        brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        theme: z.enum(PORTAL_THEMES),
        layout: z.enum(PORTAL_LAYOUTS),
      })
      .strict(),
  )
  .max(32)
  .refine((rows) => new Set(rows.map((r) => r.subnet)).size === rows.length, "Use one design per network");

export function selectDesign(rows: z.infer<typeof networkDesigns>, source: string) {
  const ip = source.replace(/^::ffff:/i, "");
  if (!z.ipv4().safeParse(ip).success) return;
  const value = ipv4Number(ip);
  let best,
    longest = 0;
  for (const { subnet, network: _, ...style } of rows) {
    const [base, bits] = subnet.split("/");
    const start = ipv4Number(base);
    if (Number(bits) > longest && value >= start && value < start + 2 ** (32 - Number(bits))) {
      best = style;
      longest = Number(bits);
    }
  }
  return best;
}

export function unavailableNetwork(
  settings: {
    networkDesigns?: z.infer<typeof networkDesigns>;
    methodRoom: boolean;
    methodTerms: boolean;
    methodCode: boolean;
  },
  free: boolean,
) {
  return settings.networkDesigns?.find(({ access }) =>
    access === "terms"
      ? !settings.methodTerms || !free
      : access === "room"
        ? !settings.methodRoom
        : access === "code" && !settings.methodCode,
  );
}

export const portalBody = z
  .object({
    networkDesigns,
    termsIntro: z.string().trim().min(1).max(64),
    termsTitle: z.string().trim().min(1).max(60),
    termsAccept: z.string().trim().min(1).max(40),
    planHeading: z.string().trim().max(65),
    headlineFont: z.enum(PORTAL_FONTS),
    headline: z.string().trim().max(64),
    helpHeading: z.string().trim().min(1).max(40),
    helpText: z.string().trim().min(1).max(600),
    termsLabel: z.string().trim().min(1).max(24),
    roomLabel: z.string().trim().min(1).max(24),
    codeLabel: z.string().trim().min(1).max(24),
    codePlaceholder: z.string().trim().min(1).max(40),
    roomField: z.string().trim().min(1).max(40),
    surnameField: z.string().trim().min(1).max(40),
    onlineHeading: z.string().trim().min(1).max(80),
    castHeading: z.string().trim().min(1).max(80),
    castNote: z.string().trim().max(160),
    menusHeading: z.string().trim().min(1).max(50),
    pagesHeading: z.string().trim().min(1).max(50),
    tvHeading: z.string().trim().min(1).max(60),
    showNetwork: z.boolean(),
    showHelp: z.boolean(),
    welcomeTv: z.boolean(),
    primaryMethod: z.enum(["terms", "room", "code"]),
    buttonShape: z.enum(["pill", "soft", "square"]),
    hotelName: z.string().trim().min(1).max(80),
    networkName: z.string().trim().max(32),
    logoAssetId: z.string().nullable(),
    backgroundAssetId: z.string().nullable(),
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1f6f5c"),
    font: z.enum(PORTAL_FONTS),
    welcomeText: z.string().max(300),
    termsText: z.string().max(5000),
    termsButton: z.string().trim().min(1).max(40),
    codeButton: z.string().trim().min(1).max(40),
    methodTerms: z.boolean(),
    methodCode: z.boolean(),
    layout: z.enum(PORTAL_LAYOUTS),
    theme: z.enum(PORTAL_THEMES),
    showSpeed: z.boolean(),
    freeNote: z.string().max(200),
    codeHeading: z.string().max(80),
    codeHint: z.string().max(200),
    onlineText: z.string().max(200),
    logoSize: z.number().int().min(24).max(160),
    logoAlign: z.enum(LOGO_ALIGNS),
    logoPlate: z.boolean(),
    showHotelName: z.boolean(),
    backgroundFocusX: z.number().min(0).max(100),
    backgroundFocusY: z.number().min(0).max(100),
    backgroundDim: z.number().int().min(0).max(80),
    welcomeCast: z.boolean(),
    welcomeMenus: z.boolean(),
    welcomePages: z.boolean(),
    methodRoom: z.boolean(),
    roomPlanId: z.string().max(64).nullable(),
    roomHeading: z.string().trim().min(1).max(80),
    roomButton: z.string().trim().min(1).max(40),
  })
  .partial();
