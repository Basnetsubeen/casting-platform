import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { parseCsv, toAirports } from "../scripts/build-airports.mjs";

const CSV = [
  "id,ident,type,name,latitude_deg,longitude_deg,iso_country,municipality,scheduled_service,iata_code",
  '1,YSSY,large_airport,"Sydney Kingsford Smith International Airport",-33.946098,151.177002,AU,Sydney,yes,SYD',
  '2,X1,small_airport,"Tiny ""Strip""",1,2,AU,Nowhere,yes,TNY',
  "3,YMML,medium_airport,Melbourne,-37.67,144.84,AU,,yes,MEL",
  "4,X2,large_airport,Closed,1,2,AU,Gone,no,GON",
  "5,X3,large_airport,No code,1,2,AU,Here,yes,",
].join("\r\n");

describe("build-airports", () => {
  it("parses quoted fields with commas and doubled quotes", () => {
    expect(parseCsv('a,"b, c","d ""e"""\n1,2,3')).toEqual([["a", "b, c", 'd "e"'], ["1", "2", "3"]]);
  });
  it("keeps scheduled large and medium airports with an IATA code", () => {
    expect(toAirports(parseCsv(CSV))).toEqual([
      { iata: "MEL", name: "Melbourne", city: "Melbourne", country: "AU", lat: -37.67, lon: 144.84 },
      { iata: "SYD", name: "Sydney Kingsford Smith International Airport", city: "Sydney", country: "AU", lat: -33.9461, lon: 151.177 },
    ]);
  });
});

describe("bundled airport list", () => {
  it("ships with the backend and finds Sydney's airport", async () => {
    const { loadAirports, nearestAirports } = await import("../src/local-info/airports.js");
    const list = loadAirports();
    expect(list.length).toBeGreaterThan(3000);
    expect(nearestAirports(list, -33.8688, 151.2093, 1)[0].iata).toBe("SYD");
  });
});
