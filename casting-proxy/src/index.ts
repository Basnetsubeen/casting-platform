import { createProxy } from "./app.js";

const isolatedRoom = process.env.CAST_ISOLATED_MDNS_ROOM?.trim();
const { app, address } = createProxy({
  backendUrl: process.env.BACKEND_URL ?? "http://backend:4000",
  sharedSecret: process.env.PROXY_SHARED_SECRET ?? "proxy-secret",
  isolatedRoom,
});

if (isolatedRoom) {
  const { default: mdns } = await import("multicast-dns");
  const m = mdns();
  m.on("query", (query) => {
    for (const { name, type } of query.questions) {
      if (type !== "A") continue;
      void address(name).then(data => {
        if (data) m.respond({ answers: [{ name, type: "A", ttl: 2, data }] });
      });
    }
  });
  app.addHook("onClose", async () => { m.destroy(); });
}

await app.listen({ port: 4100, host: "0.0.0.0" });
