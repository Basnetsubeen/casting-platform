import { randomUUID } from "node:crypto";

export interface PasspointFor { /** The hotel's own domain name, which its access points announce. */ domain: string; name: string; user: string; password: string; /** PEM. */ ca: string; until: Date }
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), der = (pem: string) => pem.replace(/-----[^-]+-----|\s/g, "");
const time = (d: Date) => d.toISOString().slice(0, 19) + "Z", b64 = (s: string) => Buffer.from(s).toString("base64");

/** For iPhone, iPad and Mac. Key names from Apple's published schema (github.com/apple/device-management). It removes itself when the stay ends. */
export function applePasspoint(p: PasspointFor) {
  const id = "hotel.passpoint." + p.domain, trust = randomUUID().toUpperCase();
  const part = (type: string, uuid: string, name: string, more: string) => `<dict><key>PayloadType</key><string>${type}</string><key>PayloadVersion</key><integer>1</integer><key>PayloadIdentifier</key><string>${id}.${type}</string><key>PayloadUUID</key><string>${uuid}</string><key>PayloadDisplayName</key><string>${xml(name)}</string>${more}</dict>`;
  const list = (v: string) => `<array><string>${v}</string></array>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>PayloadType</key><string>Configuration</string><key>PayloadVersion</key><integer>1</integer><key>PayloadIdentifier</key><string>${id}</string><key>PayloadUUID</key><string>${randomUUID().toUpperCase()}</string>
<key>PayloadDisplayName</key><string>${xml(p.name)}</string><key>PayloadDescription</key><string>Connects this device to the hotel’s Wi-Fi by itself, encrypted, until the end of the stay.</string><key>RemovalDate</key><date>${time(p.until)}</date>
<key>PayloadContent</key><array>
${part("com.apple.security.root", trust, "Hotel sign-in certificate", `<key>PayloadContent</key><data>${der(p.ca)}</data>`)}
${part("com.apple.wifi.managed", randomUUID().toUpperCase(), p.name, `<key>IsHotspot</key><true/><key>AutoJoin</key><true/><key>EncryptionType</key><string>WPA2</string><key>DomainName</key><string>${p.domain}</string><key>NAIRealmNames</key>${list(p.domain)}<key>DisplayedOperatorName</key><string>${xml(p.name)}</string>
<key>EAPClientConfiguration</key><dict><key>AcceptEAPTypes</key><array><integer>21</integer></array><key>TTLSInnerAuthentication</key><string>MSCHAPv2</string><key>UserName</key><string>${xml(p.user)}</string><key>UserPassword</key><string>${xml(p.password)}</string><key>OuterIdentity</key><string>anonymous@${p.domain}</string><key>PayloadCertificateAnchorUUID</key>${list(trust)}<key>TLSTrustedServerNames</key>${list("signin.hotel.internal")}</dict>`)}
</array></dict></plist>
`;
}

/**
 * For Android 8 and later (source.android.com, "Passpoint R1 provisioning"). Android checks our certificate against the domain.
 * AAAServerTrustedNames is left out on purpose: with it, Android ignores the certificate in this file and asks for a public one.
 */
export function androidPasspoint(p: PasspointFor) {
  const node = (name: string, inside: string) => `<Node><NodeName>${name}</NodeName>${inside}</Node>`, leaf = (name: string, value: string) => node(name, `<Value>${xml(value)}</Value>`);
  const profile = `<MgmtTree xmlns="syncml:dmddf1.2"><VerDTD>1.2</VerDTD><Node><NodeName>PerProviderSubscription</NodeName><RTProperties><Type><DDFName>urn:wfa:mo:hotspot2dot0-perprovidersubscription:1.0</DDFName></Type></RTProperties>${node("i001",
    node("HomeSP", leaf("FriendlyName", p.name) + leaf("FQDN", p.domain))
    + node("Credential", leaf("Realm", p.domain) + node("UsernamePassword", leaf("Username", p.user) + leaf("Password", b64(p.password)) + node("EAPMethod", leaf("EAPType", "21") + leaf("InnerMethod", "MS-CHAP-V2"))))
    + node("SubscriptionParameters", leaf("ExpirationDate", time(p.until))))}</Node></MgmtTree>`;
  const edge = "passpoint-" + randomUUID(), part = (type: string, body: string) => `--${edge}\nContent-Type: ${type}\nContent-Transfer-Encoding: base64\n\n${body}\n`;
  return b64(`Content-Type: multipart/mixed; boundary=${edge}\nContent-Transfer-Encoding: base64\n\n${part("application/x-passpoint-profile", b64(profile))}${part("application/x-x509-ca-cert", der(p.ca))}--${edge}--\n`);
}
