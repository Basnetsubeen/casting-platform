// Check a trusted test listener before migrating any administrators.
import { connect } from "node:tls";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const [host, port, trust] = process.argv.slice(2);
if (!host || !port || !trust) throw Error("Expected HOST PORT CA.pem");
const ca = readFileSync(trust);
function handshake(ecdhCurve, version = "TLSv1.3") {
  return new Promise((resolve, reject) => {
    const socket = connect({
      host,
      port: Number(port),
      servername: host,
      ca,
      rejectUnauthorized: true,
      ecdhCurve,
      minVersion: version,
      maxVersion: version,
    });
    socket.setTimeout(6000, () => socket.destroy(Error("Connection timed out")));
    socket.once("error", reject);
    socket.once("secureConnect", () => {
      resolve(socket.getProtocol());
      socket.end();
    });
  });
}
assert.equal(await handshake("X25519MLKEM768"), "TLSv1.3");
await assert.rejects(handshake("X25519"), /alert handshake failure/i);
await assert.rejects(handshake("X25519", "TLSv1.2"), /alert protocol version/i);
console.log("Trusted hybrid TLS 1.3 succeeded. Classical-only and TLS 1.2 clients rejected.");
