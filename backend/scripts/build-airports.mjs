// Builds data/airports.json, and the town lights of the hub's globe, from OurAirports' airports.csv (public domain, https://ourairports.com/data/).
// Keeps large and medium airports with scheduled service and an IATA code.
// Usage: node scripts/build-airports.mjs <path/to/airports.csv>
import { readFileSync, writeFileSync } from "node:fs";

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function toAirports(rows) {
  const [head, ...body] = rows;
  const col = Object.fromEntries(head.map((h, i) => [h, i]));
  return body
    .filter((r) => ["large_airport", "medium_airport"].includes(r[col.type]) && r[col.scheduled_service] === "yes" && /^[A-Z]{3}$/.test(r[col.iata_code]))
    .map((r) => ({
      iata: r[col.iata_code],
      name: r[col.name],
      city: r[col.municipality] || r[col.name],
      country: r[col.iso_country],
      lat: Math.round(Number(r[col.latitude_deg]) * 1e4) / 1e4,
      lon: Math.round(Number(r[col.longitude_deg]) * 1e4) / 1e4,
    }))
    .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon))
    .sort((a, b) => a.iata.localeCompare(b.iata));
}

if (process.argv[2]) {
  const list = toAirports(parseCsv(readFileSync(process.argv[2], "utf8")));
  writeFileSync(new URL("../data/airports.json", import.meta.url), JSON.stringify(list) + "\n");
  writeFileSync(new URL("../../cms/app/components/scene/towns.json", import.meta.url), JSON.stringify(list.flatMap((a) => [Math.round(a.lat * 10), Math.round(a.lon * 10)])) + "\n");
  console.log(`wrote ${list.length} airports`);
}
