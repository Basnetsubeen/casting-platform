// Run once in a private offline environment. No keys are printed or overwritten.
import { generateKeyPairSync, createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir || process.argv.length !== 3) throw Error("Provide a new, private output directory.");
process.umask(0o077);
mkdirSync(dir, { mode: 0o700 });
for (const purpose of ["RECOVERY", "LICENSE"]) {
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  const spki = publicKey.export({ type: "spki", format: "der" });
  const prefix = "FLEET_" + purpose + "_MLDSA_";
  writeFileSync(
    join(dir, prefix + "PRIVATE_KEY"),
    privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    { flag: "wx", mode: 0o600 },
  );
  writeFileSync(join(dir, prefix + "PUBLIC_KEY"), spki.toString("base64"), { flag: "wx", mode: 0o600 });
  console.log(prefix + "PUBLIC_KEY SHA256", createHash("sha256").update(spki).digest("hex"));
}
