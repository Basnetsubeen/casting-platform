import { expect, it } from "vitest";
import { byFloor, floorOf, parseList } from "../../cms/app/lib/rooms.js";

it("reads the floor from a room number", () => {
  expect(["1401", "321", "1401A", "012", "12", "Lobby", "Gym 2"].map(floorOf)).toEqual([14, 3, 14, 0, null, null, null]);
  expect(byFloor(["1402", "Lobby", "321", "1401"], (r) => r)).toMatchObject([
    { label: "Floor 3", rooms: ["321"] }, { label: "Floor 14", rooms: ["1401", "1402"] }, { label: "Other areas", rooms: ["Lobby"] },
  ]);
});

it("reads a pasted list from a spreadsheet or a text file", () => {
  expect(parseList("Room\tType\tSerial\tMAC\n1401\tTV\t0ABC123X\taa:bb:cc:00:00:01\n\n1401, iPad, DMPX1234\r\n1402;Chromecast;AA-BB-CC-00-00-02")).toEqual([
    { roomNumber: "1401", kind: "tv", serial: "0ABC123X", mac: "aa:bb:cc:00:00:01" },
    { roomNumber: "1401", kind: "ipad", serial: "DMPX1234" },
    { roomNumber: "1402", kind: "cast-dongle", mac: "AA-BB-CC-00-00-02" },
  ]);
  // Rows with no number still go to the server, which names the row that needs fixing.
  expect(parseList("1403, TV")).toEqual([{ roomNumber: "1403", kind: "tv" }]);
});
