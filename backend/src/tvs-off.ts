/** Switches on every TV of one room. Fine when at least one took it: a room's second TV may be unplugged. */
export async function tvsOn(room: string, devices: RoomDevice[], send: (id: string) => Promise<string | null>): Promise<void> {
  const tvs = devices.filter((d) => d.roomNumber === room && ["android-tv", "lg-webos", "samsung-tizen", "philips"].includes(d.platform));
  if (!tvs.length) throw new Error("No TV of this room is on the device list.");
  const answers = await Promise.all(tvs.map((d) => send(d.id).catch((e: Error) => e.message)));
  if (answers.every((a) => a !== null)) throw new Error(answers.join(". "));
}

export type RoomDevice = { id: string; name: string; roomNumber?: string; platform: string };

/** Puts every TV of one room into standby. `send` answers null, or why it did not work. Throws when a TV may still be on. `asked`: TVs that got the order through their own page. */
export async function tvsOff(room: string, devices: RoomDevice[], send: (id: string) => Promise<string | null>, asked = 0): Promise<string> {
  const later = !asked ? "" : `${asked === 1 ? "A Samsung TV was" : asked + " Samsung TVs were"} asked to go to standby, within half a minute.`;
  const tvs = devices.filter((d) => d.roomNumber === room && d.platform === "android-tv");
  if (!tvs.length) { if (later) return later; throw new Error("No TV in this room can be switched off from here. Only Android TVs and Samsung hotel TVs that are on can."); }
  const answers = await Promise.all(tvs.map(async (d) => { const fault = await send(d.id).catch((e: Error) => e.message); return fault && `${d.name}: ${fault}`; })), faults = answers.filter(Boolean), done = tvs.length - faults.length;
  if (faults.length) throw new Error((tvs.length > 1 ? `${done} of ${tvs.length} TVs ${done === 1 ? "was" : "were"} switched off. ` : "") + faults.join(". "));
  return (tvs.length === 1 ? "The TV was switched off." : `${tvs.length} TVs were switched off.`) + (later && " " + later);
}
