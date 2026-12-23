// Preloaded into the console server. Next.js passes on whatever X-Forwarded-For the browser sent, so without this
// anyone could invent the address that sign-in limits and blocks are counted against (backend/src/shield.ts).
const http = require("node:http");

const { emit } = http.Server.prototype;
// The TLS proxy on this machine stamps the real address itself. TRUST_PROXY=1 says the same about another proxy.
const local = /^(::1$|(::ffff:)?127\.)/;
http.Server.prototype.emit = function (event, req, ...rest) {
  if (event === "request" || event === "upgrade") {
    const peer = req.socket.remoteAddress ?? "";
    if (process.env.TRUST_PROXY !== "1" && !local.test(peer)) req.headers["x-forwarded-for"] = peer;
  }
  return emit.call(this, event, req, ...rest);
};
