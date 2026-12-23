/** What each port is for, in the words staff see. */
export const ROLES: Record<string, string> = {
  WAN: "Internet", HOTSPOT: "Guest Wi-Fi", VLAN_TRUNK: "TV networks", IPTV: "TV headend", CORPORATE: "Staff network",
  PMS: "Booking system", LAN: "Private LAN", MGMT: "Management", SPARE: "Not used",
};
