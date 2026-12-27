import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { promises as fs } from "node:fs";
import type { CommandRunner } from "./apply.js";
import { VPN_INTERFACE, VPN_KEY } from "./types.js";

/** WireGuard keys are bare X25519 keys: the last 32 bytes of Node's encodings. */
const bare = (key: KeyObject) =>
  key.export(key.type === "private" ? { type: "pkcs8", format: "der" } : { type: "spki", format: "der" }).subarray(-32).toString("base64");
const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");

export function newKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  return { privateKey: bare(privateKey), publicKey: bare(publicKey) };
}
const publicOf = (key: string) =>
  bare(createPublicKey(createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(key, "base64")]), format: "der", type: "pkcs8" })));

/** Makes the gateway's own key once. systemd-networkd reads it, nobody else. Returns the public half. */
export async function ensureVpnKey(path = VPN_KEY, rootOnly = false): Promise<string> {
  try {
    return publicOf((await fs.readFile(path, "utf8")).trim());
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const { privateKey, publicKey } = newKeys();
  await fs.writeFile(path + ".tmp", privateKey + "\n", { mode: rootOnly ? 0o600 : 0o640, flush: true });
  const group = (await fs.readFile("/etc/group", "utf8").catch(() => "")).match(/^systemd-network:[^:]*:(\d+):/m);
  if (!rootOnly && group && process.getuid?.() === 0) await fs.chown(path + ".tmp", 0, Number(group[1]));
  await fs.rename(path + ".tmp", path);
  return publicKey;
}

/** Who is connected. `wg` also prints the private key on the first line, which is skipped and never returned. */
export function parsePeers(dump: string) {
  return dump.trim().split("\n").slice(1).filter(Boolean).map((line) => {
    const [publicKey, , , , handshake, rx, tx] = line.split("\t");
    return { publicKey, lastSeen: Number(handshake) ? Number(handshake) * 1000 : null, rx: Number(rx), tx: Number(tx) };
  });
}
export async function peers(runner: CommandRunner) {
  return runner.run("wg", ["show", VPN_INTERFACE, "dump"]).then((r) => parsePeers(r.stdout), () => null);
}
