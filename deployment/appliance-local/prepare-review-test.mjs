// Assemble disposable test inputs from a fresh fault-drill.sh run.
// Keep the superseded room proposal so the replacement workflow is exercised.
// Never rewrite patch IDs, evidence, timestamps or decision records.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const [dir, previous] = process.argv.slice(2);
assert(dir && previous, "Pass the new drill directory and the prior synthetic original.json");
const raw = readFileSync(join(dir, "evidence.json"), "utf8");
const { reviews, tasks, withheld } = JSON.parse(raw);
assert.equal(tasks, 0);
assert.deepEqual(withheld, []);
const room = JSON.parse(readFileSync(previous, "utf8")).find(r => r.profile === "early-room");
// The decision test imports the proposals as unscoped synthetic lab reviews.
// No hotel records or access grants are copied into its empty database.
const originals = reviews.map(r => r.profile === "early-room" ? room : {...r, hotelId:null});
assert.equal(new Set(originals.map(r => r.profile)).size, 4);
assert.notEqual(room.results.code.id, reviews.find(r => r.profile === "early-room").results.code.id);
const targets = originals.map(({profile, id, results}) => ({profile, id, patchId:results.code.id}));
for (const [name, data] of [["original", originals], ["input", {raw,targets}]]) {
  writeFileSync(join(dir, name+".json"), JSON.stringify(data), {flag:"wx",mode:0o600});
}
