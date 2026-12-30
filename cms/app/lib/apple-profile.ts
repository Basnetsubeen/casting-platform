// A configuration profile for iPhone, iPad and Mac. Key names from Apple's published schema (github.com/apple/device-management).
type Value = string | number | boolean | Value[] | { data: string } | { [key: string]: Value };

const text = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function plist(v: Value): string {
  if (typeof v === "string") return `<string>${text(v)}</string>`;
  if (typeof v === "number") return `<integer>${v}</integer>`;
  if (typeof v === "boolean") return `<${v}/>`;
  if (Array.isArray(v)) return `<array>${v.map(plist).join("")}</array>`;
  if (typeof v.data === "string") return `<data>${v.data}</data>`;
  return `<dict>${Object.entries(v).map(([k, x]) => `<key>${k}</key>${plist(x)}`).join("\n")}</dict>`;
}
/** Not randomUUID: browsers offer that only on HTTPS pages. */
function uuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("").replace(/(.{8})(.{4})(.{4})(.{4})(.*)/, "$1-$2-$3-$4-$5").toUpperCase();
}

/** The device's certificate, trust in the hotel's, and the Wi-Fi when it is named. The password is left out on purpose: the file alone opens nothing. */
export function appleProfile(made: { name: string; apple: string }, ca: string, server: string, wifi: string): string {
  const ID = "hotel.device-sign-in", trust = uuid(), own = uuid();
  const part = (type: string, id: string, name: string, more: { [key: string]: Value }) => ({ PayloadType: type, PayloadVersion: 1, PayloadIdentifier: `${ID}.${type}`, PayloadUUID: id, PayloadDisplayName: name, ...more });
  const parts: Value[] = [
    part("com.apple.security.root", trust, "Hotel sign-in certificate", { PayloadContent: { data: ca.replace(/-----[^-]+-----|\s/g, "") } }),
    part("com.apple.security.pkcs12", own, `Certificate for ${made.name}`, { PayloadCertificateFileName: made.name + ".p12", PayloadContent: { data: made.apple } }),
  ];
  if (wifi) parts.push(part("com.apple.wifi.managed", uuid(), wifi, {
    // WPA2 also joins WPA3 networks, from iOS 16 and macOS 13.
    SSID_STR: wifi, HIDDEN_NETWORK: false, AutoJoin: true, EncryptionType: "WPA2", PayloadCertificateUUID: own,
    EAPClientConfiguration: { AcceptEAPTypes: [13], UserName: made.name, PayloadCertificateAnchorUUID: [trust], TLSTrustedServerNames: [server], TLSMinimumVersion: "1.2", TLSMaximumVersion: "1.2" },
  }));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">${plist({ PayloadType: "Configuration", PayloadVersion: 1, PayloadIdentifier: ID, PayloadUUID: uuid(), PayloadDisplayName: "Hotel network sign-in",
    PayloadDescription: "Lets this device sign in to the hotel's network with its own certificate.", PayloadContent: parts })}</plist>
`;
}
