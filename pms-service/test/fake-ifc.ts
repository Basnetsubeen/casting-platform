import net from "node:net";
import { encode, FiasDecoder, type FiasRecord } from "../src/fias/codec.js";

export async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("until: timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Fake IFC: listens (adapter dials it) or dials an adapter that listens. Records everything received. */
export class FakeIfc {
  records: FiasRecord[] = [];
  connections = 0;
  port = 0;
  private server?: net.Server;
  private socks = new Set<net.Socket>();
  constructor(private answerLA = true, private charset: "utf-8" | "windows-1252" = "utf-8") {}

  static async listen(answerLA = true, charset: "utf-8" | "windows-1252" = "utf-8"): Promise<FakeIfc> {
    const f = new FakeIfc(answerLA, charset);
    f.server = net.createServer((s) => f.adopt(s));
    await new Promise<void>((r) => f.server!.listen(0, "127.0.0.1", r));
    f.port = (f.server.address() as net.AddressInfo).port;
    return f;
  }

  static async dial(port: number, answerLA = true): Promise<FakeIfc> {
    const f = new FakeIfc(answerLA);
    const s = net.connect(port, "127.0.0.1");
    await new Promise<void>((r) => s.once("connect", r));
    f.adopt(s);
    return f;
  }

  private adopt(s: net.Socket): void {
    this.connections++;
    this.socks.add(s);
    const dec = new FiasDecoder(this.charset);
    s.on("data", (d) => {
      for (const r of dec.push(d)) {
        this.records.push(r);
        if (this.answerLA && r.type === "LA") this.send({ type: "LA", fields: {} });
      }
    });
    s.on("error", () => {});
    s.on("close", () => this.socks.delete(s));
  }

  send(r: FiasRecord): void {
    for (const s of this.socks) s.write(encode(r, this.charset));
  }
  drop(): void {
    for (const s of this.socks) s.destroy();
  }
  types(): string[] {
    return this.records.map((r) => r.type);
  }
  async close(): Promise<void> {
    this.drop();
    if (this.server) await new Promise<void>((r) => this.server!.close(() => r()));
  }
}
