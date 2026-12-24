import { expect, it } from "vitest";
import { byFloor, floorOf, parseList, roomList, roomText } from "../../cms/app/lib/rooms.js";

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

it("reads rooms and ranges, and writes them short again", () => {
  expect(roomList("101-103, 305 ; Suite1")).toEqual(["101", "102", "103", "305", "Suite1"]);
  expect(roomList("0101 - 0103")).toEqual(["0101", "0102", "0103"]);
  for (const wrong of ["", "110-101", "1-5000", "101-", "a-b"]) expect(roomList(wrong), wrong).toBeNull();
  expect(roomText(["305", "102", "101", "103", "Suite1", "306"])).toBe("101-103, 305, 306, Suite1");
});
