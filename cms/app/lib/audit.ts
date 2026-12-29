const VERB: Record<string, string> = { POST: "Added", PUT: "Changed", PATCH: "Changed", DELETE: "Deleted" };
const text = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };

// First match wins. A sentence starting with "+" gets the verb for its method.
const NAMES: [RegExp, string][] = [
  [/^\/ops\/ask$/, "Asked a question about the hotel"],
  [/^\/ops\/automations\/preview$/, "Tried an automation on the last week"], [/^\/ops\/automations/, "+ an automation"],
  [/^\/ops\/review\/security$/, "Decided about a blocked or new device"], [/^\/ops\/review\/staff$/, "Decided about a held sign-in"], [/^\/ops\/review\/casting$/, "Decided about a casting repair"], [/^\/ops\/review\/iptv$/, "Decided about a TV channel"], [/^\/ops\/review/, "Decided something under Review"],
  [/^\/ops\/room-ready$/, "Changed automatic room preparation"], [/^\/ops\/router-care$/, "Changed automatic isolation of untrusted routers"], [/^\/ops\/cast-care$/, "Changed whether Chromecasts are repaired automatically"], [/^\/admin\/iptv\/care$/, "Changed how TV channels are looked after"],
  [/^\/auth\/browsers\//, "Forgot a known browser"], [/^\/auth\/browsers$/, "Changed whether new browsers wait for approval"], [/^\/security\/approvals\//, "Revoked a device’s network approval"], [/^\/security\/banned\//, "Let an internet address back in"],
  [/^\/ops\/cast-tests$/, "Changed when casting is tested"],
  [/^\/ops\/emergency\/end$/, "Ended the emergency message"], [/^\/ops\/emergency\/messages$/, "Changed the emergency messages"], [/^\/ops\/emergency\/panel$/, "Changed the alarm panel’s connection"], [/^\/ops\/emergency$/, "Started an emergency message or a drill"],
  [/^\/network\/known-devices\/forget$/, "Removed the names of hotel devices"], [/^\/network\/known-devices$/, "Named hotel devices"],
  [/^\/network\/gateway\/lines$/, "Tested an internet line, or changed its nightly test"],
  [/^\/fleet\/alert-rules\/[^/]+\/test$/, "Sent a test alert"], [/^\/fleet\/alert-rules\/[^/]+\/delete$/, "Deleted an alert rule"], [/^\/fleet\/alert-rules/, "Saved an alert rule"],
  [/^\/fleet\/releases$/, "Sent a system release to its first hotels"], [/^\/fleet\/releases\/([^/]+)$/, "Changed the rollout of system release $1"],
  [/^\/fleet\/firmware$/, "Chose the version a TV or Chromecast model should run"],
  [/^\/fleet\/standards\/all$/, "Changed the standards for every hotel"], [/^\/fleet\/standards\//, "Changed the standards for a part of the organisation"],
  [/^\/fleet\/hotels\/portfolio\/units\/[^/]+\/delete$/, "Deleted a part of the organisation"], [/^\/fleet\/hotels\/portfolio\/units\/[^/]+$/, "Renamed or moved a part of the organisation"],
  [/^\/fleet\/hotels\/portfolio\/units$/, "Added a part of the organisation"], [/^\/fleet\/hotels\/portfolio\/move$/, "Moved hotels in the organisation"],
  [/^\/hub-console$/, "Opened this controller from the hub"], [/^\/fleet\/hotels\/([^/]+)\/console$/, "Opened the controller of $1"],
  [/^\/fleet\/hotels\/([^/]+)\/rotate$/, "Replaced the reporting key of $1"], [/^\/fleet\/hotels\/([^/]+)\/revoke$/, "Revoked the reporting key of $1"],
  [/^\/fleet\/hotels\/([^/]+)\/brand$/, "Changed where $1 belongs"], [/^\/fleet\/hotels$/, "Registered a hotel"],
  [/^\/meeting-rooms\/([^/]+)$/, "Changed whether $1 is a meeting room"], [/^\/admin\/films/, "+ a film"], [/^\/ops\/orders\//, "Moved a room order on"], [/^\/ops\/message-templates/, "+ a message template"], [/^\/ops\/guest-groups\/[^/]+\/message/, "Messaged a guest group"], [/^\/ops\/guest-groups/, "+ a guest group"],
  [/^\/screens\/[^/]+\/code/, "Made a code for a lobby screen"], [/^\/screens/, "+ a lobby screen"], [/^\/screen-shows/, "+ a lobby show"], [/^\/screen-alert/, "Changed the urgent message on lobby screens"],
  [/^\/device-tasks/, "+ a waiting TV action"], [/^\/hotel-time/, "Changed the hotel’s time zone"],
  [/^\/auth\/sso\/[^/]+\/start$/, "Started single sign-on"],
  [/^\/auth\/refresh$/, "Renewed a session"], [/^\/auth\/logout$/, "Signed out"],
  [/^\/auth\/(login|waiting)$/, "Sign-in"], [/^\/auth\/password$/, "Changed own password"],
  [/^\/auth\/passkeys\/start$/, "Asked to add a passkey"], [/^\/auth\/passkeys\/only$/, "Changed whether codes sign them in"], [/^\/auth\/passkeys(\/[^/]+)?$/, "Added or removed a passkey"],
  [/^\/users\/[^/]+\/mfa\/reset$/, "Reset a user’s authenticator"], [/^\/users\/[^/]+\/password$/, "Set a user’s password"], [/^\/users\/[^/]+\/unlock$/, "Unlocked a user"], [/^\/users/, "+ a user"],
  [/^\/rooms\/([^/]+)\/guest$/, "Changed the guest in room $1"], [/^\/rooms\/([^/]+)\/end-session$/, "Disconnected phones from room $1"], [/^\/rooms$/, "+ a room"], [/^\/sessions\/[^/]+\/end$/, "Disconnected a guest’s phone"],
  [/^\/dm\/casting\/test\//, "Tested casting in a room"], [/^\/dm\/casting\/rules/, "Changed the casting rules"], [/^\/dm\/casting\/ended/, "Cleared the TV in a room"],
  [/^\/dm\/devices\/[^/]+\/actions\/([^/?]+)/, "Ran “$1” on a device"], [/^\/dm\/devices\/[^/]+\/diagnostics/, "Checked a device"], [/^\/dm\/devices\/[^/]+\/refresh/, "Refreshed a device"], [/^\/dm\/devices\/bulk/, "Ran an action on several devices"],
  [/^\/dm\/equipment\/(close|reopen)$/, "Switched a network socket off or on"], [/^\/dm\/equipment\/([^/]+\/)?restart/, "Restarted an access point through its socket"], [/^\/dm\/equipment\/[^/]+\/check/, "Checked a switch or access point"], [/^\/dm\/equipment/, "+ a switch or access point"],
  [/^\/dm\/places\//, "Said which room a device is in"], [/^\/dm\/devices/, "+ a device"], [/^\/dm\/discover/, "Searched for Chromecasts"], [/^\/dm\/setup\/expected/, "+ a device before arrival"], [/^\/dm\/setup\/arrivals\/[^/]+\/assign/, "Gave a new device a room"], [/^\/dm\/setup\/arrivals\/[^/]+\/ignore/, "Ignored a new device"], [/^\/dm\/setup\/check/, "Checked for new devices"], [/^\/dm\/setup/, "Changed the device networks"],
  [/^\/network\/gateway\/guest-check/, "Tested the guest networks"], [/^\/network\/gateway\/pair/, "Paired, switched or removed the spare device"], [/^\/network\/gateway\/reach/, "Tested a network address"], [/^\/network\/gateway\/lookup/, "Looked up a name"], [/^\/network\/gateway\/version/, "Opened a saved version of the network"], [/^\/network\/gateway\/line-key/, "Entered an internet line's password"], [/^\/network\/gateway\/tunnel-key/, "Saved an IPsec key"], [/^\/network\/gateway\/capture/, "Captured network traffic"], [/^\/network\/gateway\/vpn-key/, "Created a VPN key"], [/^\/network\/gateway$/, "Applied or checked gateway settings"], [/^\/network\/ports\/([^/]+)/, "Changed port $1"],
  [/^\/security\/isolate$/, "Isolated a device"], [/^\/security\/isolate\//, "Released a device"], [/^\/security\/incidents\//, "Closed or reopened a security incident"], [/^\/security\/habits\//, "Made a device’s behaviour be learned again"], [/^\/security\/held\//, "Allowed a name that was blocked automatically"], [/^\/security\/policy/, "Changed the security settings"], [/^\/security\/rules\/update/, "Updated the threat rules"], [/^\/security\/certificate$/, "Made a new inspection certificate"],
  [/^\/security\/log-export\/test$/, "Tested the log export"], [/^\/security\/log-export$/, "Changed the log export"], [/^\/ops\/protection\/unblock/, "Unblocked an address"],
  [/^\/ops\/availability/, "Changed the availability targets"], [/^\/reports\/[^/]+\/send/, "Emailed a report"], [/^\/reports/, "+ a scheduled report"], [/^\/meetings/, "+ an event"], [/^\/wifi\/access/, "Changed Wi-Fi keys and device access"], [/^\/wifi\/plans/, "+ a Wi-Fi plan"], [/^\/wifi\/codes\/[^/]+\/extend/, "Extended an access code"], [/^\/wifi\/codes\/[^/]+\/revoke/, "Cancelled an access code"], [/^\/wifi\/codes/, "Created access codes"], [/^\/wifi\/allowed-devices/, "+ an allowed device"], [/^\/wifi\/sessions\/[^/]+\/disconnect/, "Signed a guest device out"], [/^\/wifi\/sessions/, "Changed a guest device’s speed"], [/^\/wifi\/device-rules\/clear/, "Removed limits from guest devices"], [/^\/wifi\/device-rules/, "Limited or blocked guest devices"], [/^\/wifi\/fair-use/, "Changed the Wi-Fi busy hours"], [/^\/wifi\/assets/, "Uploaded a sign-in page picture"], [/^\/wifi\/areas\/[^/]+\/password/, "Changed an area’s Wi-Fi password"], [/^\/wifi\/areas/, "+ a service area"], [/^\/wifi\/portals/, "+ a sign-in page"], [/^\/wifi\/promos/, "+ a Wi-Fi promotion"], [/^\/wifi\/charges\/[^/]+\/done/, "Marked a room charge as billed"], [/^\/wifi\/charges\/[^/]+\/cancel/, "Cancelled a room charge"], [/^\/wifi\/charges\/[^/]+\/send/, "Sent a room charge again"],
  [/^\/wifi\/portal/, "Changed the sign-in pages"],
  [/^\/tv\/(class|theme)e?s\/[^/]+\/publish/, "Published a TV $1"], [/^\/tv\/(class|theme)e?s\/[^/]+\/discard/, "Discarded changes to a TV $1"], [/^\/tv\/(class|theme)e?s\/[^/]+\/duplicate/, "Copied a TV $1"], [/^\/tv\/classes\/[^/]+\/default/, "Changed the default TV class"], [/^\/tv\/(class|theme)e?s/, "+ a TV $1"], [/^\/tv\/assignments\/rooms/, "Changed the class of rooms"], [/^\/tv\/assignments\/tvs/, "Changed the class of a TV"],
  [/^\/admin\/iptv\/packages/, "Changed which channels each TV class gets"], [/^\/admin\/iptv\/channels/, "+ a channel"], [/^\/headend\/channels/, "+ a headend channel"], [/^\/headend\/scan/, "Searched for TV channels"], [/^\/headend\/inputs\/.+\/cam/, "Used a TV card menu"], [/^\/headend/, "Changed the TV headend"], [/^\/admin\/iptv\/import/, "Imported channels"], [/^\/admin\/iptv\/guide-sync/, "Changed or updated the TV guide"], [/^\/admin\/iptv\/settings/, "Changed the channel settings"], [/^\/admin\/site-config/, "Changed the site settings"],
  [/^\/admin\/announcement-series/, "Scheduled repeating announcements"], [/^\/announcements/, "+ an announcement"], [/^\/menus\/items/, "+ a dish"], [/^\/menus\/[^/]+\/items/, "Added a dish"], [/^\/menus/, "+ a menu"], [/^\/services/, "+ a hotel service"], [/^\/schedules/, "+ an event"], [/^\/pages/, "+ a custom page"], [/^\/landing-page/, "Changed the casting page"], [/^\/media/, "+ a media item"],
  [/^\/library\/playlists/, "+ a playlist"], [/^\/library\/uploads\/[^/]+\/finish/, "Uploaded a file"], [/^\/library\/uploads/, "Started or cancelled an upload"], [/^\/library\/items/, "+ a library file"],
  [/^\/ops\/request-options/, "+ a guest request type"], [/^\/ops\/room-requests/, "Completed a guest request"], [/^\/ops\/messages\/occupied/, "Messaged all occupied rooms"], [/^\/ops\/rooms\/([^/]+)\/messages/, "Messaged room $1"], [/^\/ops\/rooms\/([^/]+)\/wake-up\/handled/, "Handled the wake-up call for room $1"], [/^\/ops\/rooms\/([^/]+)\/wake-up/, "Changed the wake-up call for room $1"], [/^\/ops\/rooms\/([^/]+)\/tvs/, "Paired a TV in room $1"], [/^\/ops\/room-tvs/, "Removed a paired TV"],
  [/^\/ops\/tablets\/setup-key/, "Created an iPad setup key"], [/^\/ops\/tablets\/expected/, "Added iPads before arrival"], [/^\/ops\/tablets\/([^/]+)\/expected/, "Removed an expected iPad from room $1"], [/^\/ops\/tablets\/([^/]+)\/code/, "Created an iPad code for room $1"], [/^\/ops\/tablets\/([^/]+)/, "Disconnected the iPad in room $1"], [/^\/ops\/survey/, "Changed the guest survey"],
  [/^\/ops\/backups\/[^/]+\/verify/, "Checked a backup"], [/^\/ops\/backups/, "Started a backup"], [/^\/ops\/alerts?/, "Changed or tested alert email"], [/^\/ops\/monitor/, "Acknowledged an alert"], [/^\/ops\/(workloads|services)/, "Changed a service"],
  [/^\/appliance\/update$/, "Restarted the device to finish an update"], [/^\/appliance\/locate/, "Flashed the status light"], [/^\/appliance\/test/, "Tested the hardware"], [/^\/appliance\/pin/, "Changed the hardware PIN"],
  [/^\/pms\/config/, "Changed the property system settings"], [/^\/pms\/resync/, "Synced the property system"], [/^\/pms\/test/, "Tested the property system"], [/^\/pms\/webhook\/token/, "Created a property system key"], [/^\/local-info/, "Changed or updated location and weather"],
];

/** One plain sentence for a line of the audit log. Undefined when the request has no name yet. */
export function describeChange(method: string, route: string, target: string | null): string | undefined {
  const path = (target ?? route).split("?")[0].replace(/^\/api/, "");
  // Done in a hotel's own console, through the hub.
  const there = path.match(/^\/fleet\/hotels\/([^/]+)\/console\/(.+)$/);
  if (there) return there[2] === "close" ? "Closed the controller of " + there[1] : (describeChange(method, "/api/" + there[2], null) ?? "Changed something") + ", at " + there[1];
  for (const [match, name] of NAMES) {
    const m = path.match(match);
    if (m) return name.replace(/^\+/, VERB[method] ?? "Changed").replace("$1", () => text(m[1] ?? ""));
  }
}
