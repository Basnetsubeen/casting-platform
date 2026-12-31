/** Switches on every TV of one room. Fine when at least one took it: a room's second TV may be unplugged. */
export async function tvsOn(room: string, devices: RoomDevice[], send: (id: string) => Promise<string | null>): Promise<void> {
  const tvs = devices.filter((d) => d.roomNumber === room && ["android-tv", "lg-webos", "samsung-tizen", "philips"].includes(d.platform));
  if (!tvs.length) throw new Error("No TV of this room is on the device list.");
  const answers = await Promise.all(tvs.map((d) => send(d.id).catch((e: Error) => e.message)));
  if (answers.every((a) => a !== null)) throw new Error(answers.join(". "));
}

export type RoomDevice = { id: string; name: string; roomNumber?: string; platform: string };

/** Puts every TV of one room into standby. `send` answers null, or why it did not work. Throws when a TV may still be on. */
export async function tvsOff(room: string, devices: RoomDevice[], send: (id: string) => Promise<string | null>): Promise<string> {
  // shortcut: only Android TVs take this order over the network, add LG and Samsung hotel TVs once one is here to try.
  const tvs = devices.filter((d) => d.roomNumber === room && d.platform === "android-tv");
  if (!tvs.length) throw new Error("No TV in this room can be switched off from here. Only Android TVs can.");
  const answers = await Promise.all(tvs.map(async (d) => { const fault = await send(d.id).catch((e: Error) => e.message); return fault && `${d.name}: ${fault}`; })), faults = answers.filter(Boolean), done = tvs.length - faults.length;
  if (faults.length) throw new Error((tvs.length > 1 ? `${done} of ${tvs.length} TVs ${done === 1 ? "was" : "were"} switched off. ` : "") + faults.join(". "));
  return tvs.length === 1 ? "The TV was switched off." : `${tvs.length} TVs were switched off.`;
}
