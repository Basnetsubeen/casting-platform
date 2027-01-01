import { expect, it } from "vitest";
import { link } from "../src/fleet/bucket.js";
import { copySettings, kept } from "../src/fleet/copies.js";

const at = new Date("2013-05-24T00:00:00Z");
// The worked example in Amazon's guide to Signature Version 4, with its published example keys.
const bucket = { url: "https://examplebucket.s3.amazonaws.com", region: "us-east-1", key: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };

it("signs a link the way Amazon's own example does", () => {
  expect(link(bucket, "GET", "test.txt", {}, 86400, at)).toMatch(/^https:\/\/examplebucket\.s3\.amazonaws\.com\/test\.txt\?.*X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

it("keeps the bucket in the path for stores that name it there, and every action has its own signature", () => {
  const own = { ...bucket, url: "http://127.0.0.1:9000/backups" }, one = link(own, "PUT", "aa/one.tar.age", { partNumber: "1", uploadId: "a b" }, 60, at);
  expect(one).toMatch(/^http:\/\/127\.0\.0\.1:9000\/backups\/aa\/one\.tar\.age\?/);
  expect(one).toContain("uploadId=a%20b");
  expect(one).not.toContain(own.secret);
  const mark = (url: string) => new URL(url).searchParams.get("X-Amz-Signature");
  expect(new Set([one, link(own, "GET", "aa/one.tar.age", { partNumber: "1", uploadId: "a b" }, 60, at), link(own, "PUT", "bb/one.tar.age", { partNumber: "1", uploadId: "a b" }, 60, at)].map(mark)).size).toBe(3);
});

const good = { FLEET_BACKUP_BUCKET: "https://b.s3.eu-west-1.amazonaws.com", FLEET_BACKUP_REGION: "eu-west-1", FLEET_BACKUP_KEY: "id", FLEET_BACKUP_SECRET: "secret", FLEET_BACKUP_RECIPIENT: "age1" + "q".repeat(58) };
it("is off without a bucket, and refuses half a configuration", () => {
  expect(copySettings({})).toBeNull();
  expect(copySettings(good)).toMatchObject({ days: 1, recipient: good.FLEET_BACKUP_RECIPIENT, bucket: { region: "eu-west-1" } });
  expect(copySettings({ ...good, FLEET_BACKUP_DAYS: "7" })?.days).toBe(7);
  for (const bad of [{ FLEET_BACKUP_SECRET: "" }, { FLEET_BACKUP_RECIPIENT: "AGE-SECRET-KEY-1" + "Q".repeat(58) }, { FLEET_BACKUP_BUCKET: "http://b.example.com" }, { FLEET_BACKUP_BUCKET: "https://u:p@b.example.com" }, { FLEET_BACKUP_DAYS: "0" }])
    expect(() => copySettings({ ...good, ...bad }), JSON.stringify(bad)).toThrow(/FLEET_BACKUP/);
  // What it says may reach a log, so it never repeats what was set.
  try { copySettings({ ...good, FLEET_BACKUP_RECIPIENT: "AGE-SECRET-KEY-1PRIVATE" }); } catch (e) { expect(String(e)).not.toContain("PRIVATE"); }
});

it("keeps seven days, then one a week for five weeks and one a month for a year", () => {
  const rows = Array.from({ length: 800 }, (_, i) => ({ id: String(i), taken: new Date(Date.UTC(2027, 0, 1, 2) - i * 86_400_000) }));
  const ids = kept(rows), left = rows.filter((r) => ids.has(r.id));
  expect(left.slice(0, 7).map((r) => r.id)).toEqual(["0", "1", "2", "3", "4", "5", "6"]);
  expect(left.length).toBeGreaterThanOrEqual(17);
  expect(left.length).toBeLessThanOrEqual(23);
  expect(Number(left.at(-1)!.id)).toBe(307);
  // Running it every day must not thin out what an earlier day decided to keep.
  let store: typeof rows = [];
  for (const r of [...rows].reverse()) { store = [r, ...store]; const ids = kept(store); store = store.filter((x) => ids.has(x.id)); }
  expect(new Set(store.map((r) => r.taken.toISOString().slice(0, 7))).size).toBe(12);
  expect(kept([])).toEqual(new Set());
  // A hotel that was closed for months keeps its last copies.
  expect(kept(rows.slice(700, 703)).size).toBe(3);
});
