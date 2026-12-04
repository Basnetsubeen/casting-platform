import { describe, it, expect } from "vitest";
import { formatName, welcomeSentence, roomKey } from "../src/pms/format.js";

describe("formatName", () => {
  const g = { title: "Mr", firstName: "subin", lastName: "Basnet" };
  it("formats tokens", () => {
    expect(formatName("{TITLE} {First} {LAST}", g)).toBe("MR Subin BASNET");
    expect(formatName("{title} {FIRST} {Last}", g)).toBe("mr SUBIN Basnet");
  });
  it("drops missing parts without stray spaces", () => {
    expect(formatName("{TITLE} {First} {LAST}", { ...g, title: null })).toBe("Subin BASNET");
    expect(formatName("{TITLE} {First} {LAST}", { title: "  ", firstName: " a " })).toBe("A");
  });
  it("capitalises title and word parts", () => {
    expect(formatName("{Title}", { title: "MRS" })).toBe("Mrs");
    expect(formatName("{First}", { firstName: "jean-luc" })).toBe("Jean-Luc");
    expect(formatName("{Last}", { lastName: "o'brien" })).toBe("O'Brien");
    expect(formatName("{LAST}", { lastName: "müller" })).toBe("MÜLLER");
  });
  it("leaves unknown tokens", () => {
    expect(formatName("{Nope} {First}", g)).toBe("{Nope} Subin");
  });
});

describe("welcomeSentence", () => {
  it("fills name and hotel", () => {
    expect(welcomeSentence("Welcome {Name}", "MR Subin BASNET", "Lumen")).toBe("Welcome MR Subin BASNET");
    expect(welcomeSentence("Welcome to {Hotel}, {Name}", "Ann", "Lumen")).toBe("Welcome to Lumen, Ann");
  });
  it("inserts $ patterns in names literally", () => {
    expect(welcomeSentence("Welcome to {Hotel}, {Name}", "A$&B $1", "Inn $'")).toBe("Welcome to Inn $', A$&B $1");
  });
  it("drops dangling comma with no name", () => {
    expect(welcomeSentence("Welcome to {Hotel}, {Name}", "", "Lumen")).toBe("Welcome to Lumen");
    expect(welcomeSentence("Welcome to {Hotel},{Name}", "", "Lumen")).toBe("Welcome to Lumen");
  });
});

describe("roomKey", () => {
  it("normalises", () => {
    expect(roomKey(" 0101 ", true)).toBe("101");
    expect(roomKey("0101", false)).toBe("0101");
    expect(roomKey("000", true)).toBe("0");
  });
});
