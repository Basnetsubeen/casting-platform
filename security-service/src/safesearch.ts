import { promises as fs } from "node:fs";
import path from "node:path";
import type { Policy } from "./policy.js";

/** https://www.google.com/supported_domains, read 2026-12-24. */
const GOOGLE = "com ad ae com.af com.ag al am co.ao com.ar as at com.au az ba com.bd be bf bg com.bh bi bj com.bn com.bo com.br bs bt co.bw by com.bz ca cd cf cg ch ci co.ck cl cm cn com.co co.cr com.cu cv com.cy cz de dj dk dm com.do dz com.ec ee com.eg es com.et fi com.fj fm fr ga ge gg com.gh com.gi gl gm gr com.gt gy com.hk hn hr ht hu co.id ie co.il im co.in iq is it je com.jm jo co.jp co.ke com.kh ki kg co.kr com.kw kz la com.lb li lk co.ls lt lu lv com.ly co.ma md me mg mk ml com.mm mn com.mt mu mv mw com.mx com.my co.mz com.na com.ng com.ni ne nl no com.np nr nu co.nz com.om com.pa com.pe com.pg com.ph com.pk pl pn com.pr ps pt com.py com.qa ro ru rw com.sa com.sb sc se com.sg sh si sk com.sl sn so sm sr st com.sv td tg co.th com.tj tl tm tn to com.tr tt com.tw co.tz com.ua co.ug co.uk com.uy co.uz com.vc co.ve co.vi com.vn vu ws rs co.za co.zm co.zw cat".split(" ");
/**
 * Names the guest network's DNS answers with the search company's own locked address, as each documents for schools and companies.
 * Exact names only: google.com itself also carries mail and sign-in.
 */
const SEARCH = [
  { to: "forcesafesearch.google.com", names: GOOGLE.map((d) => "www.google." + d) },
  { to: "strict.bing.com", names: ["www.bing.com", "edgeservices.bing.com"] },
  { to: "safe.duckduckgo.com", names: ["duckduckgo.com", "www.duckduckgo.com"] },
];
const YOUTUBE = ["www.youtube.com", "m.youtube.com", "youtubei.googleapis.com", "youtube.googleapis.com", "www.youtube-nocookie.com"];
/** Firefox and iCloud Private Relay ask for these first. "No such name" tells them this network needs its own DNS. */
const OWN_DNS = ["use-application-dns.net", "mask.icloud.com", "mask-h2.icloud.com"];
type Wanted = Policy["safeSearch"];

export const locks = (w: Wanted) => w.search || w.youtube !== "off";
export const targets = (w: Wanted) => [...(w.search ? SEARCH : []), ...(w.youtube === "off" ? [] : [{ to: w.youtube === "strict" ? "restrict.youtube.com" : "restrictmoderate.youtube.com", names: YOUTUBE }])];

/** Writes the two files portal-service's DNS reads. */
export class SafeSearch {
  /** The last address of each locked name. They move rarely, so an old one beats none. */
  private known = new Map<string, string>();
  missing: string[] = [];
  private written = "";
  constructor(private readonly dir: string, private readonly resolve: (name: string) => Promise<string[]>, private readonly reload: () => Promise<unknown>) {}

  async apply(wanted: Wanted) {
    const all = targets(wanted);
    await Promise.all(all.map(async ({ to }) => {
      const [ip] = await this.resolve(to).catch(() => []);
      if (ip && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) this.known.set(to, ip);
    }));
    this.missing = all.filter(({ to }) => !this.known.has(to)).map(({ to }) => to);
    // A few names on each line: DNS programs limit how long one may be.
    const hosts = all.flatMap(({ to, names }) => (this.known.has(to) ? names.map((n) => `${this.known.get(to)} ${n}`) : [])).join("\n") + "\n";
    const servers = locks(wanted) ? OWN_DNS.map((n) => `server=/${n}/`).join("\n") + "\n" : "";
    if (this.written === hosts + servers) return;
    await fs.mkdir(path.join(this.dir, "hosts"), { recursive: true });
    await fs.writeFile(path.join(this.dir, "hosts", "search"), hosts);
    await fs.writeFile(path.join(this.dir, "servers"), servers);
    await this.reload();
    this.written = hosts + servers;
  }
}
