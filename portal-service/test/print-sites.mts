// Writes the files test/sites.sh loads: the DNS config, the website table and the sign-in table.
import { writeFileSync } from "node:fs";
import { dnsmasqConf, guestNetFrom, nftRuleset, sitesRuleset } from "../src/generators.js";

const net = guestNetFrom([
  { role: "WAN", interfaceName: "port1" },
  {
    role: "HOTSPOT",
    interfaceName: "port2",
    preAuthSites: ["login.example.com"],
    dns: { servers: ["198.18.0.2"], names: [{ name: "tv.hotel.example", address: "10.50.0.5" }] },
  },
]);
const dir = process.argv[2];
writeFileSync(dir + "/dnsmasq.conf", dnsmasqConf(net, "/tmp"));
writeFileSync(dir + "/sites.nft", sitesRuleset(net));
writeFileSync(dir + "/portal.nft", nftRuleset(net, []));
