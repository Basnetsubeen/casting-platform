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
