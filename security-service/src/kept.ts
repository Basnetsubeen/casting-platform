// The same file is in every service that keeps settings. network-config-service/test/kept.test.ts checks they match.
import { promises as fs } from "node:fs";
import path from "node:path";

/** Makes a new name, or a deleted one, survive a power cut too. */
async function settle(file: string) {
  const dir = await fs.open(path.dirname(file));
  try { await dir.sync(); } finally { await dir.close(); }
}
const missing = (e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; };

/** Saves so that a power cut leaves the old settings or the new ones, never half of them. The save before stays beside it as ".old". Not for two saves at once. */
export async function keep(file: string, text: string, mode = 0o600): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file + ".new", text, { mode, flush: true });
  await fs.rm(file + ".old", { force: true });
  // Not a reason to refuse the save: this is the first one, or the disk has no links.
  await fs.link(file, file + ".old").catch(() => undefined);
  await fs.rename(file + ".new", file);
  await settle(file);
}

/** Deletes settings on purpose, so neither they nor the save before them come back. */
export async function forget(file: string): Promise<void> {
  await fs.rm(file + ".old", { force: true });
  await fs.rm(file, { force: true });
  await settle(file).catch(missing);
}

/** Reads settings, or the save before them when a failing disk damaged the file. Null when nothing was ever saved. Throws when both are damaged, so nobody mistakes that for a new device. */
export async function kept<T>(file: string, read: (text: string) => T): Promise<T | null> {
  const text = await fs.readFile(file, "utf8").catch(missing);
  let fault: unknown = Error("missing");
  if (text !== null) try { return read(text); } catch (error) { fault = error; }
  const old = await fs.readFile(file + ".old", "utf8").catch(missing);
  if (old === null && text === null) return null;
  if (text !== null) await fs.copyFile(file, file + ".damaged").catch(() => undefined);
  if (old === null) throw fault;
  const found = read(old);
  console.error(`${file} was damaged. The save before it is in use.`);
  await fs.rm(file, { force: true });
  await fs.link(file + ".old", file).catch(() => fs.copyFile(file + ".old", file));
  return found;
}
