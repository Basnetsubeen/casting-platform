import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";

/** Sends a made-up address to a server that preloads the console's guard, and returns what the server saw. */
function seen(env: Record<string, string>) {
  const code = `
    const http = require("node:http"), os = require("node:os");
    const lan = Object.values(os.networkInterfaces()).flat().find(a => a.family === "IPv4" && !a.internal)?.address;
    const s = http.createServer((q, r) => r.end(q.headers["x-forwarded-for"] ?? "none")).listen(0, "0.0.0.0", async () => {
      const ask = async host => (await fetch("http://" + host + ":" + s.address().port, { headers: { "x-forwarded-for": "9.9.9.9" } })).text();
      console.log(JSON.stringify({ lan, network: lan ? await ask(lan) : lan, local: await ask("127.0.0.1") }));
      s.close();
    });`;
  const preload = path.resolve(__dirname, "../../cms/client-address.cjs");
  return JSON.parse(execFileSync(process.execPath, ["--require", preload, "-e", code], { env: { ...process.env, ...env }, encoding: "utf8" }));
}

it("replaces an address the browser made up, and trusts only the proxy in front of the console", () => {
  const direct = seen({});
  expect(direct.network).toBe(direct.lan);
  expect(direct.local).toBe("9.9.9.9");
  if (direct.lan) expect(seen({ TRUST_PROXY: "1" }).network).toBe("9.9.9.9");
});
