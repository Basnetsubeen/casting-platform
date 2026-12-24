/** Websites whose connections are never opened, in groups staff can switch. Each name covers its subdomains. */
export const GROUPS = [
  { id: "banking", name: "Banking and payments", note: "Bank, card and payment sites",
    domains: ["paypal.com", "paypalobjects.com", "stripe.com", "stripe.network", "adyen.com", "squareup.com", "braintreegateway.com", "worldpay.com", "authorize.net", "visa.com", "mastercard.com",
      "americanexpress.com", "wise.com", "revolut.com", "chase.com", "bankofamerica.com", "wellsfargo.com", "citi.com", "hsbc.com", "barclays.com", "barclays.co.uk", "lloydsbank.co.uk", "natwest.com",
      "santander.com", "bnpparibas.com", "ing.com", "commbank.com.au", "westpac.com.au", "nab.com.au", "anz.com", "bank", "anz.com.au"] },
  { id: "health", name: "Health", note: "Health records, pharmacies and insurers",
    domains: ["nhs.uk", "mychart.com", "medicare.gov", "healthcare.gov", "cvs.com", "walgreens.com", "teladoc.com", "myhealthrecord.gov.au", "servicesaustralia.gov.au", "medibank.com.au", "bupa.com", "bupa.com.au", "cigna.com", "aetna.com"] },
  { id: "government", name: "Government", note: "Tax, identity and public services",
    domains: ["gov", "gov.uk", "gov.au", "gov.nz", "gov.sg", "gc.ca", "canada.ca", "europa.eu", "gouv.fr", "govt.nz"] },
  { id: "pinned", name: "Apps that refuse inspection", note: "These apps only accept their own certificates and stop working when opened",
    domains: ["apple.com", "icloud.com", "icloud-content.com", "mzstatic.com", "cdn-apple.com", "itunes.com", "whatsapp.com", "whatsapp.net", "signal.org", "whispersystems.org", "dropbox.com", "dropboxapi.com",
      "zoom.us", "webex.com", "teams.microsoft.com", "play.googleapis.com", "android.clients.google.com", "android.googleapis.com", "clients.google.com", "push.apple.com", "slack-edge.com", "spotify.com"] },
  { id: "updates", name: "Software updates", note: "Signed by their makers already",
    domains: ["windowsupdate.com", "update.microsoft.com", "delivery.mp.microsoft.com", "events.data.microsoft.com", "dl.delivery.mp.microsoft.com", "swcdn.apple.com", "gvt1.com", "gvt2.com", "ubuntu.com", "debian.org", "redhat.com"] },
] as const;
export const GROUP_IDS = GROUPS.map((g) => g.id) as [string, ...string[]];

/** Finds the reason a site is left closed: its group, "listed", or null. */
export function matcher(groups: readonly string[], sites: readonly string[]): (host: string) => string | null {
  const why = new Map<string, string>();
  for (const g of GROUPS) if (groups.includes(g.id)) for (const d of g.domains) why.set(d, g.id);
  for (const s of sites) why.set(s, "listed");
  return (host) => {
    for (let name = host; ; ) {
      const reason = why.get(name);
      if (reason) return reason;
      const dot = name.indexOf(".");
      if (dot < 0) return null;
      name = name.slice(dot + 1);
    }
  };
}
