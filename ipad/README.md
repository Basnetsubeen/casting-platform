# Room iPads

The guest screen at `/tablet` works with the CMS and the backend. Each enrolled tablet belongs to one room. The iPad app opens that screen without general browsing controls. Apple device management enforces the device lock.

## Try the controls

Open **Management → Hotel → Room iPads → Try interactive demo** or visit `/tablet/demo` in a browser. The demo uses the same guest interface with in-memory fixtures. Reload to reset it. Requests complete automatically after about 12 seconds. It never calls the tablet API. Casting and Wi-Fi show guidance only. Use `/tablet` for enrolled devices.

Tap a pendant to switch it, the bed to set an alarm, the window for shades or the TV for its remote. The labelled shortcuts and control list are also available. When a device is unreachable, **Check connection** refreshes the readings and **Request help** opens the service request options.

## Prepare the property

1. Deploy the updated backend and CMS together. Install dependencies, generate the Prisma client and run `npx prisma migrate deploy` from the backend against the intended database. Use the migration, since it includes the stay reset trigger and an index that prevents duplicate open requests.
2. Serve the tablet on a dedicated trusted HTTPS origin such as `https://rooms.example.org`. Proxy `/tablet`, `/_next/static/` and the `/casting-api/api/tablet` endpoints to the CMS, preserving cookies and disabling API caching. Set `BACKEND_URL` for the CMS before building. Confirm that any hotel artwork can load from this origin. Keep the management site separate. Restrict the tablet origin to managed devices on the hotel network. The backend guest subnet check alone cannot identify clients behind every proxy.
3. Add the rooms in Management → Hotel → Guests and rooms. Configure the landing page, menus, services, announcements and channel list in the CMS. Set the public pairing site host for Cast QR links and verify the TV has a current pairing code. The tablet does not provision Cast or AirPlay receivers.
4. Optionally supply `TABLET_WIFI_SSID` and `TABLET_WIFI_PASSWORD` to the backend for a guest Wi-Fi QR. An empty password indicates an open network. Leave the SSID unset for captive portals requiring individual credentials. Never enter a staff or management network password here.

## Map physical devices

The included adapter uses the [Home Assistant REST API](https://developers.home-assistant.io/docs/api/rest/). Supply a dedicated controller URL and limited-access bearer token to the backend through deployment secrets. Set `ROOM_CONTROL_MAP` to one JSON object keyed by exact room numbers, as in this example for a Compose environment file. Restart the backend after changing the mapping.

```dotenv
ROOM_CONTROL_URL=https://controller.example.org
ROOM_CONTROL_MAP='{"201":{"lights":{"Left pendant":"light.s201_left","Right pendant":"light.s201_right","Cove":"light.s201_cove","Ceiling":"light.s201_ceiling","Night":"light.s201_night","Bath":"light.s201_bath"},"scenes":{"Bright":"scene.s201_bright","Cinema":"scene.s201_cinema","Reading":"scene.s201_read","Sleep":"scene.s201_sleep","All off":"scene.s201_off"},"shades":{"Curtain":"cover.s201_blackout","Sheer":"cover.s201_sheer"},"climate":"climate.s201","tv":"media_player.s201","channels":{"5":"5","7":"7"}}}'
```

- Set `ROOM_CONTROL_TOKEN` separately. Do not put this token on the iPad. Omit unsupported entities. Unconfigured hardware stays unavailable. Mock HTTP controllers are permitted only at 127.0.0.1.
- Create the named scenes on the controller. Confirm all scene members and grouped devices belong to the correct room. The adapter rejects duplicate entity IDs across the map but cannot inspect the physical wiring or scene contents.
- Use a Celsius controller with a single target temperature. Controls use half-degree steps from 18 to 26 °C. The guest can switch display units. Fan speeds and HVAC modes depend on what the controller reports.
- Map active IPTV channel numbers to IDs understood by the TV's `play_media` service for media type `channel`. Channel stepping uses reported media IDs or channel numbers. Otherwise the arrows send previous and next track commands. TV power, playback, mute and volume depend on TV support. Check each physical response before guest use.

## Enroll and lock

1. Use a supervised hotel iPad with iPadOS 16 or later enrolled in your mobile device management service (MDM). In full Xcode, open `HotelRoom.xcodeproj`, choose the hotel's signing team and a registered bundle ID. If the ID changes, update both `Room.xcconfig` and the App Identifier in `SingleAppMode.mobileconfig`. Build, sign and distribute the app as a managed application.
2. Send the managed app configuration string `HotelOrigin` with the exact HTTPS origin, such as `https://rooms.example.org`, without a path, query or credentials. Set the hotel's time zone and confirm network access. The app appends `/tablet` and blocks navigation elsewhere.
3. As an administrator, open Management → Hotel → Room iPads → Get setup code. Enter the 12-character code in the app within ten minutes. Confirm the displayed room number. A successful replacement disconnects the previous iPad. Revoke a missing device immediately. Re-enroll before the one-year device cookie expires.
4. Confirm MDM recovery access and test the signed app **before** deploying the included [Apple App Lock](https://developer.apple.com/documentation/devicemanagement/applock) profile over MDM. Verify that leaving the app is blocked and the device returns to it after waking and restarting. Remove the profile through MDM for servicing before removing the app. Opening the web page alone leaves normal device navigation available.

## Set up by serial number

With this, iPads find their room without a code.

1. In the hotel console, open **Devices → Device setup** and choose **Create key**.
2. Add two strings to the managed app configuration: `SetupKey` with that key, and `SerialNumber` with your device management's serial number variable. Intune uses `{{serialnumber}}` and Jamf Pro uses `$SERIALNUMBER`. Check the name in your product.
3. List each iPad's room and serial number in **Device setup**. The iPad has 30 days to claim its room, once. The room's old iPad keeps working until then.

An iPad that isn't listed shows the code screen as before. To move an iPad, list its serial number for the new room after revoking the old one.

## Guest controls

- **My room** shows an illustrative suite. The drawing uses the reported states of the pendant, cove, ceiling and night lights, curtains, sheer and television. It represents the controls available in the room and is independent of the actual floor plan. Use the room markers or the adjacent control list to make a change. The detailed lighting list also includes the bathroom.
- **Routines** combine lighting scenes, a temperature target, the blackout curtain, TV power and front desk privacy. Choose a routine to review its steps. Select No change to skip a device. Run routine sends the current selection once. Save for my stay remembers it without operating anything. Restore defaults removes the custom settings. Applying migration `20261212171000_stay_routines` is required before starting the updated backend.
- Each step uses the ordinary stay-authorised action endpoint. Sent means the controller accepted a command. Physical changes can take longer. An unconfirmed step stops subsequent steps. Earlier changes may still apply. The app never schedules retries. Check the actual room state before running it again.
- **Watch** provides the remote, casting instructions and a searchable TV and radio lineup. **Hotel** groups guest services and hotel information. **Requests** shows pending and completed requests with timestamps. Guests can cancel pending items.
- **Bedside** offers a dim clock, a local alarm and a nine-minute snooze. Times use the iPad's time zone.

## Operate a large property

Use a separate backend, database, device mapping, credentials and origin per property. Room numbers and device assignments are local to one installation. This API has no shared multi-hotel tenant boundary.

Room iPads shows counts of rooms in each group. **Open requests** counts rooms with pending work. **Overdue** means an enrolled device has not reported for at least 100 seconds. A sleeping or backgrounded iPad can appear overdue. Verify the app is awake and connected. The dashboard disables changes if a refresh fails.

Public hotel information and listings can lag by three seconds plus the tablet refresh interval. Each refresh reads the guest, requests and mapped devices separately. Per backend process the controller adapter allows 48 simultaneous background reads, four per room, with a three-second snapshot deadline. Six consecutive transport or controller overload failures pause reads for two seconds. Commands are never automatically replayed. For capacity planning, multiply mapped device count by occupied rooms and divide by the average eight-second refresh interval. Validate the actual controller under that sustained load before rollout.

## Run a pilot

- With two empty test rooms, confirm both display the check-in screen. Check in distinct test guests. Verify each light, scene, shade, thermostat and TV against the room label and ensure the other room does not change. Confirm unavailable devices show no false success when disconnected.
- Request towels twice and confirm one pending request. Front desk staff can view Do not disturb and complete requests in Room iPads. Do not disturb is a staff indicator. Dining and concierge requests ask staff for assistance and do not create paid orders.
- Test the alarm with the app in the foreground, connected, powered and audible. It uses the tablet clock and app audio for up to five minutes. Use a separate staff wake-up service for guaranteed calls.
- Check out through the PMS or clear the guest in Guests and rooms. This removes requests, privacy and the alarm and invalidates the previous stay. Ending a casting session alone does not check the guest out. The display refreshes about every eight seconds. Confirm the welcome screen before releasing the room. Check the next guest starts clean, including if they share the previous guest's name.
- Test revocation, code reuse, reconnecting after a network interruption and MDM recovery before rollout. Run the automated backend checks with `npm test` from `backend`.
