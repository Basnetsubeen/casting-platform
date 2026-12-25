# Status light, ports and reset button

How to tell what the appliance is doing, and how to fix it when you are standing next to it. The `device-status` host service runs all of this. It keeps working when the apps, the database or the internet don't.

## The status light

**Steady green means everything was checked and works.** Anything else that blinks needs a look, except on a spare device. More flashes mean more urgent.

| Light | Meaning | What to do |
|---|---|---|
| Green, steady | Healthy | Nothing |
| White, slow blink | Starting | Wait up to ten minutes |
| Blue, slow blink | An update or network change is being tried | Don't unplug it |
| Blue, long on and short off | This is the [spare device](SITE_CONTINUITY.md#a-spare-device), and it is ready | Nothing |
| Amber, 1 flash | Needs attention. Guests can carry on | Fix it when you can |
| Red, 2 flashes | No internet | Check the provider's modem and port 1 |
| Red, 3 flashes | Something guests use has stopped | Open **Device and ports** or the console menu |
| Purple, 4 flashes | Security alarm: the firewall was changed or a suspicious program is running | Call support |
| Amber, slow blink | The device can't check itself | Wait two minutes, then restart it |
| Blue, fast blink | Someone chose **Find this device** | Nothing |

Colour is never the only sign. The staff console and the console menu show the same state in words.

The light is a USB status light that Linux lists with red, green and blue parts. The parts are in [HARDWARE.md](HARDWARE.md). Without one, everything else still works.

## The reset button

Hold it, watch the light, and let go when it shows what you want.

| Held for | Light | Letting go |
|---|---|---|
| Under 3 seconds | White | Does nothing |
| 3 to 10 seconds | Blue | **Restarts.** Nothing is erased |
| 10 to 15 seconds | White | Does nothing |
| 15 to 30 seconds | Red, fast blink | **Factory reset** |
| Over 30 seconds | Back to normal | Does nothing, so a stuck button can't erase a hotel |

**A factory reset erases** guests, stays, settings, uploaded media, network ports, guest Wi-Fi, TV pairings, security rules, the console PIN and the history. **It can't be undone from the device.**

**It keeps** the system, its passwords and SSH keys from the build, and the encrypted backups. Restore a backup with the steps in [RUNNING_AND_TESTING.md](RUNNING_AND_TESTING.md#appliance-backups-and-disaster-recovery). Because backups stay, erase the disk itself before selling or returning a device.

If the power fails during the erase, it runs again at the next start.

A button wired to the board reports the restart key. A USB button can be set to send F24. To try it on a computer without a button, hold **F12** on a plugged-in keyboard. The power button can't be used, because the board cuts the power after four seconds.

The button needs the device to be running. If the system doesn't start at all, use the recovery steps for installed servers.

## Ports

The **Device and ports** page and the console menu show each port as working, needing attention, without a link, empty or not fitted. They also show speed, traffic, how many devices were heard, and which switch and socket the cable goes to when the switch announces it.

These raise a problem:

- A port that had a cable loses its link. For [joined ports](PROPERTY_NETWORK_AND_CASTING.md#joined-ports-lag), one lost cable needs attention and losing all of them is a fault
- The switch has not joined a port that should work with others
- The link is slower than 1 Gbps or only runs one way at a time
- The link keeps dropping, or packets arrive damaged
- A fibre module receives weak light

**Internet, last 24 hours** shows how fast the internet answered and when checks failed, in ten-minute steps. A gap means nothing was measured, for example while the device was off.

Each hotel’s light, ports and faults also show on the hub under [Gateways](FLEET.md#gateways-and-the-assistant).

**Lights on the jacks:** on the copper ports the network chip controls them. They show link and traffic only, and can't show our states. The two SFP+ ports can blink on request.

## Console port

Connect the console cable to a laptop and open it with any terminal program at 115200 baud, 8 data bits, no parity, 1 stop bit. A menu opens without a sign-in, because someone at the console can already unplug the device. The same menu is on a monitor and keyboard. Alt+F2 has the normal login.

The menu shows the status, tests the internet step by step, finds the device, lists recent changes and addresses, and restarts. It shows no guest names or guest addresses.

**Setting the network ports back to factory needs a PIN.** Set it beforehand under **Device and ports**. Five wrong tries lock it for 15 minutes. The change is undone after two minutes unless someone types KEEP.

## Management port

On a new device the last unused port becomes the management port. Plug in a laptop, leave its network settings on automatic, and open:

- `http://10.254.254.1` for status, the internet test and a report to download
- `http://10.254.254.1:3000` for the staff console

It has no internet and can't reach guests, TVs or staff devices. The status page has no sign-in, so it changes no settings. It only answers on that port's own address.

An existing hotel keeps its ports as they are. Choose **Management port** for a port under **Gateway & ports**. A device with fewer than six ports may have none left for it.

## Power cuts, freezes and crashes

- The board's own timer restarts a device that froze for a minute. **System → Ports, light and console** says whether the board has one.
- After a crash the system restarts itself in about ten seconds.
- When the device stopped without being asked, it says so for an hour, with how long it was off at most. It is in the history and can go out as a staff alert. A restart someone asked for is never reported.

## Limits

- If Linux itself freezes, the light keeps its last colour.
- These network chips can't measure cable length.
- Tested with simulated hardware only so far. No real light, button, console cable or appliance has been used yet.

## Try it without hardware

```bash
cd device-status && npm install && npm run build && npm test
```

Set `DEVICE_STATUS_ROOT` to a folder laid out like `/sys`, `/proc` and `/run`, and `DEVICE_STATUS_SOCKET_PATH` to a socket file. Give the backend the same `DEVICE_STATUS_SOCKET_PATH`.
