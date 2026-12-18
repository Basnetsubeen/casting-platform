import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("release evidence must match the pinned ML-DSA-65 key and the entire bundle", (t) => {
  const dir = mkdtempSync(tmpdir() + "/release-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + "/update.raucb";
  const sig = file + ".mldsa";
  const keys = (name, kind = "ml-dsa-65") => {
    const { privateKey, publicKey } = generateKeyPairSync(kind);
    writeFileSync(dir + "/" + name, publicKey.export({ type: "spki", format: "pem" }));
    writeFileSync(dir + "/" + name + ".key", privateKey.export({ type: "pkcs8", format: "pem" }));
  };
  keys("trusted");
  keys("other");
  keys("legacy", "ed25519");
  function run(action, key, expected) {
    const program = fileURLToPath(new URL("../ab/release-signature.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [program, action, dir + "/" + key, file, sig]);
    assert.equal(result.status, expected, result.stderr.toString());
  }
  writeFileSync(file, "release A");
  run("pin", "trusted", 0);
  run("pin", "legacy", 1);
  run("verify", "trusted", 1);
  run("sign", "legacy.key", 1);
  run("sign", "trusted.key", 0);
  run("sign", "trusted.key", 1);
  run("verify", "trusted", 0);
  run("verify", "other", 1);
  writeFileSync(file, "release B");
  run("verify", "trusted", 1);
  writeFileSync(file, "release A");
  const damaged = readFileSync(sig);
  damaged[100] ^= 1;
  writeFileSync(sig, damaged);
  run("verify", "trusted", 1);
  writeFileSync(sig, damaged.subarray(1));
  run("verify", "trusted", 1);
});
