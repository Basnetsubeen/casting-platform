import { expect, test } from "vitest";
import { neighbours } from "../src/lldp.js";

const tlv = (type: number, body: Buffer | string) => {
  const b = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const head = Buffer.alloc(2);
  head.writeUInt16BE((type << 9) | b.length);
  return Buffer.concat([head, b]);
};
const sub = (n: number, text: string) => Buffer.concat([Buffer.from([n]), Buffer.from(text)]);
const frame = (...tlvs: Buffer[]) => Buffer.concat([Buffer.alloc(12), Buffer.from([0x88, 0xcc]), ...tlvs, tlv(0, "")]);
const saved = (...frames: Buffer[]) => Buffer.concat(frames.flatMap((f) => {
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(f.length));
  return [size, f];
}));

test("names the switch and the socket the cable goes to", () => {
  const f = frame(tlv(1, sub(4, "\x00\x01\x02\x03\x04\x05")), tlv(2, sub(5, "Gi1/0/24")), tlv(4, "Uplink to gateway"), tlv(5, "sw-floor-3"));
  expect(neighbours(saved(f))).toEqual([{ device: "sw-floor-3", port: "Gi1/0/24", description: "Uplink to gateway" }]);
});

test("a hostile neighbour can't send control codes to the console screen or crash the reader", () => {
  const f = frame(tlv(2, sub(5, "\x1b[2Jport")), tlv(5, "x\r\n\x1b]0;evil\x07" + "y".repeat(300)));
  const [n] = neighbours(saved(f));
  expect(n.port).toBe("[2Jport");
  expect(n.device).toMatch(/^[\x20-\x7e]{1,64}$/);
  expect(neighbours(saved(f).subarray(0, 20))).toEqual([]);
  expect(neighbours(Buffer.alloc(3))).toEqual([]);
  const huge = Buffer.alloc(8);
  huge.writeBigUInt64LE(2n ** 60n);
  expect(neighbours(huge)).toEqual([]);
});

test("a port identified by its hardware address is shown in the usual form", () => {
  const f = frame(tlv(2, Buffer.from([3, 0xaa, 0xbb, 0xcc, 0, 1, 2])));
  expect(neighbours(saved(f))[0]).toEqual({ device: "", port: "aa:bb:cc:00:01:02", description: "" });
});
