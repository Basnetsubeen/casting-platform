import { expect, it } from "vitest";
import { newKey, unseal } from "../../cms/app/lib/sealed.js";
import { sealFor, starting } from "../src/staff-devices.js";

it("opens in the browser it was sealed for, and in no other", async () => {
  const mine = await newKey(), other = await newKey();
  expect(starting.safeParse({ site: "sydney-quay", key: mine.key }).success).toBe(true);
  const sealed = sealFor(mine.key, { password: "für Anna" });
  expect(await unseal(mine.own, sealed)).toEqual({ password: "für Anna" });
  await expect(unseal(other.own, sealed)).rejects.toThrow();
  await expect(unseal(mine.own, { ...sealed, data: "AAAA" + sealed.data.slice(4) })).rejects.toThrow();
});
