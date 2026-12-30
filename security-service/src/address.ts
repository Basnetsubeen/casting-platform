import type { Network } from "./networks.js";

/** Marks a connection the firewall hands to the opener. network-config-service's OPENED_MARK is the same bit. */
export const OPENED_MARK = "0x20000000";
/** What a firewall policy asks for the connections it lets through. network-config-service sets them. */
export const POLICY_MARK = { inspect: "0x08000000", skip: "0x10000000" };
/** Routing table and rule that deliver those connections to this computer. */
export const OPENED_TABLE = "90";
export const OPENER_PORT = 9443;
/** Encrypted from the first byte: web, mail sending and mail reading. */
export const TLS_PORTS = [443, 465, 993, 995, 8443];
/** Where opened traffic crosses the loopback interface, so the engine can read it. */
export const INNER_HOST = "127.0.0.2", INNER_PORT = 9444, INNER_NET = "127.64.0.0/10";
/** Never opened: hotel networks, this computer and other private ranges. */
export const PRIVATE = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/3"];

export const number = (address: string) => address.split(".").reduce((n, part) => n * 256 + Number(part), 0);
const written = (n: number) => [2 ** 24, 2 ** 16, 256, 1].map((d) => Math.floor(n / d) % 256).join(".");
export function inside(address: string, subnet: string) {
  const [base, bits] = subnet.split("/"), size = 2 ** (32 - Number(bits));
  return Math.floor(number(address) / size) === Math.floor(number(base) / size);
}
export const isPublic = (address: string) => !PRIVATE.some((p) => inside(address, p));
/** The gateway always has the first address of a network. */
export const gatewayOf = (subnet: string) => written(number(subnet.split("/")[0]) + 1);

/** On the loopback interface each device keeps an address of its own, so the engine still sees who is who. */
export const innerSource = (index: number, client: string) => `127.${64 + index}.${client.split(".").slice(2).join(".")}`;
export const innerNet = (index: number) => `127.${64 + index}.0.0/16`;
export function deviceOf(address: string, networks: Network[]) {
  const [first, second, ...rest] = address.split(".");
  const network = first === "127" ? networks[Number(second) - 64] : undefined;
  return network ? network.subnet.split(".").slice(0, 2).concat(rest).join(".") : address;
}
