# Automatic device setup and per-hotel tree: design

## Intent

Staff enter a new TV or iPad once, before it arrives. When it joins the hotel's device network the platform recognises it, puts it in its room and reads its details. Everything is shown under its own hotel, by floor and room. The model is Windows Autopilot and Configuration Manager: register the hardware ID first, let the device finish by itself.

## Before this change

- A TV or dongle is added by hand with its IP address. Discovery runs only when someone clicks it and finds Google Cast devices only.
- Model, firmware and serial come from Cast or Android debugging after the device is added. Samsung, LG and Philips TVs report nothing.
- A changed IP address is not followed. The old address keeps being used, even for restarts.
- Firmware is saved once and never updated.
- A room iPad needs a 12-character code typed on the iPad.
- The hub has region, organisation, brand and site. It stops at the site.

## Decisions

| Question | Choice | Why |
|---|---|---|
| Where the list is kept | At the hotel | The hotel keeps working without the hub. Serial and MAC numbers stay there |
| How devices are noticed | The appliance's own network table plus Cast discovery, every minute | No scanning, and no new traffic to guest devices |
| Which networks | Only networks staff choose. Guest networks are always refused | A guest's phone must never appear in a device list |
| What identifies a TV | MAC address, or a serial number the TV reports | Most TVs do not report a serial until Android debugging is approved |
| Unknown device | Listed under New devices. Never given a room automatically | Joining the network is not proof of anything |
| What a match gives | A room label, monitoring and, for Cast devices, the room's casting address. No guest details, no staff access | A MAC address can be copied |
| Numbers disagree | Not set up. Shown with the reason | Wrong room is worse than waiting |
| iPads | The iPad app sends its serial and a hotel setup key, both supplied by device management (MDM) | An iPad does not reveal its serial on the network |

## Approaches considered

1. **Match at the hotel (chosen).** Extends device-manager. Works offline.
2. Match at the hub. One place to look, but new devices would wait for the internet link and hardware numbers would leave the hotel.
3. Vendor clouds only (Samsung, LG, Philips, Google, Apple). Best control, but each needs a partner account and hotels mix brands.

## Parts

- `device-manager/src/setup.ts`: expected list, sweep, matching, new devices.
- `device-manager/src/identify.ts`: reads brand, model, firmware and serial from Cast, Samsung, Philips and UPnP descriptions. Reads only, from the device's own address, with size and time limits. Android debugging is never tried on an unknown device because it shows a prompt on the screen.
- `backend/src/cast-follow.ts`: points a room's casting at its listed or moved device when only one can match.
- `backend/src/tablets.ts`: iPads expected by serial, one hotel setup key (stored as a hash), one claim per serial, 30-day limit, refused from guest Wi-Fi.
- `ipad/HotelRoom.swift`: claims its room at start when MDM supplies the serial and key.
- Hotel console, **Devices**: **Device setup** and **By floor and room**.
- Hub: brand, model and firmware for each device, and floors and rooms under each site. No serial, MAC or IP address leaves the hotel. Hubs advertise `x-fleet-details: 1` so older hubs keep working.

## Not in this change

Entering devices from the hub, TV guest-screen pairing without a code, switch-port location, 802.1X certificates, firmware updates to TVs, and vendor control of Samsung, LG and Philips TVs.
