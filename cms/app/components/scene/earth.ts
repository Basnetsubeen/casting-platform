/** The globe's land, sun and places. No drawing here, so it can be tested without a screen. */

/** Rough coastlines, drawn by hand for dots three hundred kilometres wide: [longitude, latitude, …]. */
const LAND: number[][] = [
  // North and Central America
  [-168,66,-162,70,-156,71,-141,70,-128,70,-115,68,-108,68,-95,69,-94,72,-88,70,-82,69,-86,66,-94,61,-94,58,-88,56,-82,55,-80,51,-78,53,-77,57,-78,62,-72,62,-68,59,-64,60,-61,56,-56,52,-60,50,-66,50,-65,48,-61,46,-66,44,-70,43,-71,41,-75,39,-76,35,-81,31,-80,26,-82,28,-84,30,-89,30,-94,29,-97,27,-97,22,-94,18,-91,19,-90,21,-87,21,-88,16,-84,16,-83,11,-79,9,-78,8,-81,7,-84,9,-87,12,-92,14,-96,16,-105,20,-106,23,-110,27,-114,31,-110,24,-111,26,-115,30,-117,33,-121,35,-124,40,-124,48,-130,54,-137,58,-146,60,-152,59,-158,56,-163,54,-158,58,-162,60,-166,62,-161,64],
  // Arctic islands, Greenland, Iceland, Newfoundland
  [-85,63,-72,62,-62,66,-70,70,-80,73,-90,73,-84,70,-73,67,-78,65], [-117,70,-105,69,-102,72,-108,73,-118,73], [-125,72,-116,74,-122,75], [-92,76,-80,75,-78,77,-65,82,-80,83,-92,81],
  [-73,78,-60,76,-54,70,-52,65,-46,60,-42,61,-39,65,-24,70,-20,74,-18,80,-32,83,-50,82,-66,80], [-24,65,-22,64,-18,63,-14,65,-17,66,-22,66], [-59,48,-55,51,-53,47],
  // Caribbean
  [-85,22,-80,23,-74,20,-78,20], [-74,19,-68,19,-71,18],
  // South America
  [-78,8,-72,12,-62,10,-57,6,-51,4,-50,0,-44,-2,-38,-4,-35,-7,-39,-13,-40,-20,-45,-24,-48,-26,-50,-30,-54,-34,-58,-34,-57,-38,-62,-39,-65,-43,-66,-46,-69,-51,-68,-55,-74,-52,-75,-46,-73,-39,-71,-30,-70,-20,-76,-14,-81,-6,-80,0,-77,4],
  // Europe and Asia
  [-9,37,-9,43,-2,43,-1,46,-5,48,2,51,8,54,8,57,11,56,11,54,20,54,21,57,24,59,30,60,22,61,25,65,22,66,17,62,18,59,14,55,11,59,6,58,5,62,13,67,20,70,28,71,41,67,33,66,38,64,44,68,54,68,68,68,68,73,80,73,87,75,104,78,113,74,130,71,140,73,160,70,170,69,180,69,180,65,170,60,163,59,162,56,157,51,156,57,163,62,155,59,142,59,135,54,141,53,140,48,135,43,130,42,127,39,129,35,126,35,125,39,121,39,118,39,122,37,119,35,122,31,120,27,117,23,110,21,108,21,106,18,109,12,105,9,103,11,100,13,99,9,103,4,104,1,101,3,98,8,98,16,94,16,91,22,87,21,80,15,80,11,77,8,73,17,72,21,67,24,61,25,57,26,56,27,50,30,48,30,50,26,51,24,54,24,56,26,59,23,55,17,45,13,43,13,39,21,35,28,34,31,36,36,30,36,27,37,26,40,29,41,35,42,41,41,37,45,39,47,35,46,33,45,31,46,28,44,28,41,23,40,24,38,22,37,19,41,14,45,12,45,14,42,18,40,16,38,16,39,12,42,9,44,4,43,3,42,0,39,-2,37,-6,36],
  // Britain, Ireland, Svalbard, Novaya Zemlya
  [-5,50,1,51,0,53,-2,56,-2,58,-5,58,-5,55,-3,54,-5,52], [-10,52,-6,52,-6,55,-8,55], [11,79,20,77,26,80,15,80], [52,71,57,71,68,77,58,75],
  // Africa and Madagascar
  [-6,36,10,37,11,34,20,31,22,33,32,31,34,28,37,21,39,15,43,12,51,12,48,5,42,-2,39,-6,41,-15,35,-20,35,-24,32,-27,28,-33,20,-35,18,-32,15,-27,12,-17,14,-11,12,-5,9,0,9,4,4,6,-8,4,-13,9,-17,14,-17,21,-13,28,-10,30], [49,-12,50,-16,47,-25,44,-24,44,-17],
  // South-east Asia and Japan
  [95,5,98,4,104,-2,106,-6,102,-4,98,1], [105,-7,114,-7,115,-9,106,-8], [109,1,113,3,117,7,119,5,117,1,116,-4,110,-3], [119,0,121,1,125,1,121,-1,123,-5,120,-5], [131,-1,135,-3,141,-3,147,-6,151,-10,147,-10,143,-9,138,-8,133,-4],
  [120,18,122,18,124,13,121,13,120,16], [122,7,124,6,126,7,126,10,123,9], [120,23,121,25,122,25,121,22], [80,9,82,7,81,6,80,6], [109,19,111,20,110,18],
  [130,33,132,34,136,35,140,36,141,41,140,41,137,37,131,34], [130,33,132,33,131,31], [140,42,142,45,145,43,143,42], [142,46,143,54,144,50,143,46],
  // Australia, Tasmania, New Zealand
  [114,-22,122,-18,126,-14,130,-11,136,-12,135,-15,140,-17,142,-11,146,-19,153,-25,153,-31,150,-37,146,-39,141,-38,138,-35,135,-35,131,-31,124,-33,118,-35,115,-34], [145,-41,148,-41,147,-43], [173,-35,178,-38,175,-41,174,-39], [173,-41,174,-42,169,-47,167,-46],
  // Antarctica
  [-180,-78,-150,-77,-120,-74,-100,-73,-75,-73,-60,-64,-60,-74,-35,-78,-10,-71,30,-69,60,-67,90,-66,120,-67,150,-69,170,-72,165,-78,180,-78,180,-90,-180,-90],
];

/** Whether a place is on land, near enough for a dot. */
export const onLand = (lat: number, lon: number) => LAND.some((p) => {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if (p[i + 1] > lat !== p[j + 1] > lat && lon < ((p[j] - p[i]) * (lat - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
  return inside;
});

const RAD = Math.PI / 180, turn = (v: number) => ((((v + 180) % 360) + 360) % 360) - 180;
/** The place where the sun stands straight overhead. Good to about a hundredth of a degree this century. */
export function sunSpot(time: number): { lat: number; lon: number } {
  const d = (time - 946_728_000_000) / 86_400_000, g = (357.529 + 0.98560028 * d) * RAD, l = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, tilt = 23.439 * RAD;
  return { lat: Math.asin(Math.sin(tilt) * Math.sin(l)) / RAD, lon: turn(Math.atan2(Math.cos(tilt) * Math.sin(l), Math.cos(l)) / RAD - (280.46061837 + 360.98564736629 * d)) };
}
/** Where the sun is, seen from the hotel: x to the right of someone looking at its front, y up, z towards them. The front looks to the equator. */
export function sunOver(lat: number, lon: number, time: number): { x: number; y: number; z: number } {
  const s = sunSpot(time), a = lat * RAD, b = s.lat * RAD, h = turn(lon - s.lon) * RAD, front = lat < 0 ? -1 : 1;
  const east = -Math.cos(b) * Math.sin(h), north = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(h);
  return { x: east * front, y: Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(h), z: -north * front };
}

/** A place on a ball. Longitude 0 looks at the viewer. */
export const onGlobe = (lat: number, lon: number, r: number) => ({ x: Math.cos(lat * RAD) * Math.sin(lon * RAD) * r, y: Math.sin(lat * RAD) * r, z: Math.cos(lat * RAD) * Math.cos(lon * RAD) * r });
/** The dots that are land, out of `n` spread evenly over the whole ball. */
export function landDots(n: number) {
  const out: { lat: number; lon: number }[] = [];
  for (let i = 0; i < n; i++) { const lat = Math.asin(1 - (2 * (i + 0.5)) / n) / RAD, lon = turn(i * 137.50776405); if (onLand(lat, lon)) out.push({ lat, lon }); }
  return out;
}

/** Hotels closer together than `near` degrees share a pin. */
export function gather(hotels: { id: string; lat: number; lon: number }[], near: number) {
  const pins: { hotels: string[]; lat: number; lon: number }[] = [];
  for (const h of hotels) {
    const pin = pins.find((p) => Math.hypot(p.lat - h.lat, turn(p.lon - h.lon) * Math.cos(h.lat * RAD)) < near);
    if (!pin) { pins.push({ hotels: [h.id], lat: h.lat, lon: h.lon }); continue; }
    const n = pin.hotels.push(h.id); pin.lat += (h.lat - pin.lat) / n; pin.lon = turn(pin.lon + turn(h.lon - pin.lon) / n);
  }
  return pins;
}

/** What a WMO weather code looks like. `cloud` is null when nothing was measured. */
export function skyOf(code: number | undefined): { cloud: number | null; fall: "rain" | "snow" | null; much: number } {
  if (code === undefined) return { cloud: null, fall: null, much: 0 };
  const snow = (code >= 71 && code <= 77) || code === 85 || code === 86, rain = !snow && code >= 51, heavy = [55, 57, 65, 67, 75, 82, 86, 97, 99].includes(code), light = [51, 56, 61, 71, 77, 80, 85].includes(code);
  return { cloud: code <= 1 ? code * 0.15 : code === 2 ? 0.5 : 1, fall: snow ? "snow" : rain ? "rain" : null, much: snow || rain ? (heavy ? 1 : light ? 0.35 : 0.65) : 0 };
}
