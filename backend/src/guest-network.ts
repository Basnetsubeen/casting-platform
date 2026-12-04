// Same guest subnet as network-config-service and portal-service (10.10.20.0/24).
// shortcut: fixed /24 prefix match; read it from the ports config if the guest subnet ever becomes configurable.
const GUEST_PREFIX = "10.10.20.";

/** True when a request comes from guest Wi-Fi, which must never see other rooms' guest names. */
export function fromGuestWifi(ip: string): boolean {
  return ip.replace(/^::ffff:/i, "").startsWith(GUEST_PREFIX);
}
