# Automatic device setup

Enter a TV or iPad before it arrives. When it joins the hotel's device network, it goes to its room and its details fill in. See the [design](superpowers/specs/2026-12-23-device-setup-design.md).

## Set up a hotel once

1. Open **Rooms and devices → Device setup** and choose the networks (VLANs) your TVs and iPads use. Guest networks are refused. If a chosen network later becomes a guest network, or the guest settings can't be read, setup pauses and says so.
2. For iPads, choose **Create key** and put the key in the hotel app's managed settings. See [ipad/README.md](../ipad/README.md#set-up-by-serial-number).

The appliance must be the gateway for a device network, or devices must otherwise talk to it. It reads its own network table and does not scan.

## Add devices

Paste one device per line, or copy the columns from a spreadsheet:

```text
1401, TV, AA:BB:CC:DD:EE:FF
1401, iPad, DMPX1234ABCD
1402, Chromecast, AA:BB:CC:DD:EE:01
```

Use the MAC address for TVs. Enter the one for the connection the TV will use, because cable and Wi-Fi have different addresses. A serial number works only for TVs that report it. iPads need the serial number, and their room must already exist under **Guests and rooms**.

## What happens

| Event | Result |
|---|---|
| A listed device joins | Set up in its room within about a minute, with an activity log entry |
| An unlisted device joins | Shown under **New devices** until staff choose a room or ignore it |
| The serial number differs from the one entered | Not set up. Shown with the reason |
| A device changes address | Followed by its MAC address |
| Another device takes its address | Shown offline, and no commands are sent to it until it is seen again |
| A TV updates its firmware | New version saved and logged, where the TV reports it |
| A listed or moved Cast device is online | The room's casting address follows it. If two devices could match, or the old receiver is still there, staff decide |

## A TV in the wrong room

When a TV is plugged in at another room than it is set up for, guests cast to the wrong TV. The home page then names it, and **Rooms and devices → Device setup** asks which is right. **Change to room 1207** moves the TV in the console. **Room 1205 is right** never asks again for that socket. Putting the TV back clears the line by itself.

It needs [the hotel's switches](CONSOLE.md#switches-and-access-points) to be watched, and knows the room of a socket in two ways:

- The text of the socket in the switch, such as `Room 1207`, or `1207-TV` when 1207 is a room with a device. This works at once.
- Otherwise it learns: a socket that served one room for three days belongs to that room.

Two checks, five minutes apart, have to agree. It says nothing about a device on Wi-Fi, a socket with more than four devices, a socket that leads to an access point or another switch, or a socket two rooms share. A new TV put on the socket of a room that has never had a device is not noticed, unless the switch names the room.

## What each brand reports

| Device | Brand and model | Firmware | Serial |
|---|---|---|---|
| Google Cast, Android TV | Yes | Yes | After Android debugging is approved on the TV |
| Samsung | Yes | If the TV includes it | No |
| Philips | If its local API is on | If its local API is on | If its local API is on |
| LG | Yes, through UPnP | No | If the TV includes it |
| iPad | Yes | iPadOS version | From device management |

These come from the brands' local interfaces and were tested with simulated answers. Hotel models can have them switched off. Check each model in a test room.

## Security

- A MAC address or serial number can be copied. A match gives a device a room label, monitoring and, for Cast devices, that room's casting. It never gives guest details or staff access. Keep device networks off guest Wi-Fi and use switch port security.
- The TV's own guest screen still needs its one-time code.
- The iPad key is stored as a hash. It works only with a listed serial number, once, within 30 days, and never from guest Wi-Fi. Anyone with the key and a waiting serial number could claim that room, so create a new key if it leaks.
- Unknown devices are only read. Android debugging is not tried on them, because it shows a prompt on the screen.
- MAC addresses, serial numbers and IP addresses stay at the hotel.

## Everything under its own hotel

- **Hub:** all sites → region → organisation → brand → hotel → floor → room → devices. Staff see only the hotels they are allowed to see.
- **Hotel:** **Rooms and iPads → Rooms by floor**.

The floor comes from the room number: 1401 is floor 14 and 321 is floor 3. Other names are listed under **Other areas**.

## Upgrade

Apply migration `20261223180000_tablet_setup` to hotel databases. Deploy the hub first. It answers reports with `x-fleet-details: 1`, and hotels then add brand, model, firmware and the number of waiting devices. Appliances need the new device-manager service.
