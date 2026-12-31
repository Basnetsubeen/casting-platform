/** Floor from the room number: 1401 is floor 14, 321 is floor 3. Null when the number does not say. */
export const floorOf = (room: string): number | null => {
  const n = /^(\d{3,5})[A-Za-z]?$/.exec(room.trim())?.[1];
  return n ? Math.floor(Number(n) / 100) : null;
};

/** Floors in order, each with its rooms in order. Rooms without a floor come last. */
export function byFloor<T>(items: T[], room: (item: T) => string): { floor: number | null; label: string; rooms: T[] }[] {
  const floors = new Map<number | null, T[]>();
  for (const item of items) {
    const floor = floorOf(room(item));
    floors.set(floor, [...(floors.get(floor) ?? []), item]);
  }
  return [...floors]
    .sort(([a], [b]) => (a ?? Infinity) - (b ?? Infinity))
    .map(([floor, rooms]) => ({
      floor,
      label: floor === null ? "Other areas" : floor === 0 ? "Ground floor" : `Floor ${floor}`,
      rooms: rooms.sort((a, b) => room(a).localeCompare(room(b), undefined, { numeric: true })),
    }));
}

/** Floors from the ground up. Rooms without a floor come on top. */
export const storeys = (rooms: string[]) => byFloor(rooms, (r) => r).map((f) => ({ rooms: f.rooms }));

export type NewDevice = { roomNumber: string; kind: "tv" | "cast-dongle" | "stb" | "ipad"; mac?: string; serial?: string };
const KINDS: [RegExp, NewDevice["kind"]][] = [
  [/^i-?pad$|^tablet$/i, "ipad"],
  [/^(chrome)?cast$|^(cast )?dongle$/i, "cast-dongle"],
  [/^stb$|^set-top box$|^box$/i, "stb"],
  [/^tv$/i, "tv"],
];

/** One device per line: room, type, then a serial number, a MAC address or both. Copies from a spreadsheet work. */
export function parseList(text: string): NewDevice[] {
  return text.split(/\r?\n/).flatMap((line, i) => {
    const [roomNumber = "", ...cells] = line.split(/[\t,;]/).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (!line.trim() || (i === 0 && /^room/i.test(roomNumber))) return [];
    const row: NewDevice = { roomNumber, kind: "tv" };
    for (const cell of cells.filter(Boolean)) {
      const kind = KINDS.find(([re]) => re.test(cell))?.[1];
      if (kind) row.kind = kind;
      else if (/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(cell)) row.mac = cell;
      else row.serial = cell;
    }
    return [row];
  });
}

/** "101-120, 305" becomes each room. Null when a part can't be read or a range is far too long. */
export function roomList(text: string): string[] | null {
  const rooms = new Set<string>();
  for (const part of text.split(/[\s,;]+/).filter(Boolean).join(",").replace(/,?[-–],?/g, "-").split(",").filter(Boolean)) {
    const range = /^(\d{1,5})-(\d{1,5})$/.exec(part);
    if (!range) { if (part.length > 20 || part.includes("-")) return null; rooms.add(part); continue; }
    const from = Number(range[1]), to = Number(range[2]);
    if (to < from || to - from > 999) return null;
    for (let n = from; n <= to; n++) rooms.add(String(n).padStart(range[1].length, "0"));
  }
  return rooms.size ? [...rooms] : null;
}
/** The same list written short, for people: 101-120, 305. */
export function roomText(rooms: string[]): string {
  const out: string[] = [], sorted = [...rooms].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (/^\d+$/.test(sorted[j]) && j + 1 < sorted.length && /^\d+$/.test(sorted[j + 1]) && sorted[j + 1].length === sorted[j].length && Number(sorted[j + 1]) === Number(sorted[j]) + 1) j++;
    out.push(j > i + 1 ? sorted[i] + "-" + sorted[j] : sorted.slice(i, j + 1).join(", "));
    i = j;
  }
  return out.join(", ");
}
