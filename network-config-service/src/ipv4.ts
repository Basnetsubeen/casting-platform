import { z } from "zod";
const ip = z.ipv4();
export function numberOf(addr: string) {
  return addr.split(".").reduce((v, n) => v * 256 + Number(n), 0);
}
export function dotted(n: number) {
  return [24, 16, 8, 0].map((i) => (n >>> i) & 255).join(".");
}
export function range(cidr: string) {
  const [ipText, prefix] = cidr.split("/");
  const bits = Number(prefix),
    value = numberOf(ipText),
    size = 2 ** (32 - bits),
    start = Math.floor(value / size) * size;
  return {
    bits,
    value,
    start,
    end: start + size - 1,
    valid:
      ip.safeParse(ipText).success &&
      ipText === dotted(value) &&
      value >= 2 ** 24 &&
      value < 224 * 2 ** 24 &&
      value >>> 24 !== 127 &&
      !ipText.startsWith("169.254."),
  };
}
