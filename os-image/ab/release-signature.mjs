// Detached evidence over the final, conventionally signed RAUC verity bundle.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { createReadStream, readFileSync, writeFileSync, lstatSync } from "node:fs";

const [action, keyPath, file, signature] = process.argv.slice(2);
if (!["pin", "sign", "verify"].includes(action) || !keyPath) throw Error("Invalid release key command");
const pem = readFileSync(keyPath, "utf8");
const format = action === "sign" ? "PRIVATE" : "PUBLIC";
if (
  !pem.trim().startsWith("-----BEGIN " + format + " KEY-----") ||
  !pem.trim().endsWith("-----END " + format + " KEY-----") ||
  pem.split("-----BEGIN ").length !== 2
)
  throw Error("Expected a single " + format + " KEY");
const key = action === "sign" ? createPrivateKey(pem) : createPublicKey(pem);
if (key.asymmetricKeyType !== "ml-dsa-65") throw Error("Expected a dedicated ML-DSA-65 release key");
if (action !== "pin") {
  const stat = lstatSync(file);
  if (!stat.isFile() || !stat.size) throw Error("Expected a release file");
  const hash = createHash("sha512");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  const message = Buffer.from(JSON.stringify(["casting-rauc-v1", stat.size, hash.digest("hex")]));
  if (action === "sign") {
    writeFileSync(signature, sign(null, message, key), { flag: "wx", mode: 0o600 });
  } else {
    const sig = lstatSync(signature);
    if (!sig.isFile() || sig.size !== 3309 || !verify(null, message, key, readFileSync(signature)))
      throw Error("RAUC release signature rejected");
  }
}
