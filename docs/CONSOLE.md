# Consoles

There are two. The hotel console runs on the hotel's own appliance. The hub shows every hotel, and hotel staff can sign in there to see only their own.

## Hotel console

`http://<appliance>:3000` opens the overview. The left menu lists the products. Choosing one opens its own pages beside it. Each person sees only the pages their role allows. Press `/` or ⌘K to find a room, device or page, or to [ask a question](#overview).

| Product | Pages |
|---|---|
| **Review** | [What waits for a person](#review), automatic actions, known browsers, decisions |
| **Casting** | Live, [quality and tests](#casting-quality-and-tests), Chromecasts, rules, paired guest devices, find Chromecasts, troubleshoot a room, casting page |
| **TV and IPTV** | TVs, rooms, channels, channel packages, [earlier programmes](#earlier-programmes), [sound languages](#sound-languages), what guests watch, [TV headend](HEADEND.md), classes, themes, guest content, [lobby screens](GUEST_SERVICES.md#lobby-screens), waiting actions, troubleshoot a TV |
| **Rooms and devices** | Room board, [ready for guests](#ready-for-guests), rooms by floor, guests, devices and their setup, [orders, messages](GUEST_SERVICES.md), [emergency message](#emergency-message), iPads, requests, wake-up calls, survey |
| **Guest gateway** | [Meetings and events](#meetings-and-events), service areas, sign-in pages, plans, access codes, [Wi-Fi keys and device access](PROPERTY_NETWORK_AND_CASTING.md#a-wi-fi-password-for-each-room), room charges, promotions, guest devices, allowed devices, reports |
| **Security** | Rating, policies, address lists, [incidents, threat lists](SECURITY_GATEWAY.md#incidents-lists-and-hidden-data), protection, countries and search, signatures, downloads, SSL inspection, live and stored traffic, NAT, apps and websites, SD-WAN, VPN, attacks on this server, log export |
| **Network** | Live map, [spare device](SITE_CONTINUITY.md#a-spare-device), [switches and access points](#switches-and-access-points), connected devices, interfaces and IPs, line use and speed, [what fills up next](#what-fills-up-next), networks and VLANs, [containers](PROPERTY_NETWORK_AND_CASTING.md#networks-for-containers), DHCP, TV multicast, static routes, DNS, [guest test](PROPERTY_NETWORK_AND_CASTING.md#a-pretend-guest), test and capture, change history |
| **System** | Monthly report, [availability, scheduled reports](#availability-and-scheduled-reports), what happened, automations, service monitor, services, server, backups, front panel, property system, time and weather, alert email, users and roles, audit log, [command line](#command-line) |

Addresses follow the menu, such as `/security/policies`. Old addresses such as `/admin`, `/management/monitor` and `/management?section=monitor` still work.

### Overview

The first page says what is wrong and why, not only what is offline.

- **Causes.** Every fault is traced to what it shares with others: an internet line, a switch, a socket, a network, a firmware version, a model or a floor. One dead switch is one row that explains all the rooms behind it. Each row says how sure it is, what was ruled out, which setting changed shortly before, and what to do first.
- **The building.** One window for every room. Hold the pointer over a cause to light up its rooms. It opens [in 3D](#3d-views).
- **The last 24 hours.** Internet, guests, casting and faults on one line of time. Move along it to see the building at that moment. A time before the oldest kept event shows as not checked.
- **Side panel.** Click a room, device or cause. A room shows the path from the internet to its TV, and where it breaks. **Check again** and **Restart** work from there. The address in the browser keeps the panel, so it can be sent to a colleague.
- **Service lights, the [command line](#command-line) and the bell** stay in the top bar on every page.

Each person sees only what their role may read. What could not be read is named, and never counted as healthy.

**Ask a question** in the search bar, such as "why is room 214 not casting?" or "is the internet OK?". The answer comes from the same rules on the hotel's own device, so it works without internet.

**Ask Claude to look deeper** is off until the installer sets `ASSISTANT_KEY` in the hotel's environment. It sends readings to Anthropic, an outside company, so agree on that first. Set a monthly limit for the key in the [Claude Console](https://platform.claude.com/).

- **What is sent:** the question and the readings Claude looks up. Rooms, devices, networks, switches, models and versions are replaced with other names first, and so are the ones typed in the question. Guest names are never part of the readings, but a name typed into a question is not recognised. Don't type guest or staff names.
- **What it can do:** read a room, the last events and a line's history. It can't change anything, and it can only point to steps the rules already offer.
- **Limits:** 20 questions an hour for each person and 200 a day for the hotel.
- It has been tested against a stand-in, not yet with a real key.

### 3D views

Many pages show live readings in 3D. Drag to turn, use the buttons to turn or move closer, and use **3D view** to go back to the plain view. The choice is kept in that browser.

- **The hotel**, on the overview, the Casting, TV and Rooms overviews, **Casting > Live**, **Quality and tests**, **Room board**, **Ready for guests** and **Housekeeping**. The colours above the picture say what they mean on that page. A bright window is casting, and dots run to it from the roof. A sign marks each room that fails a check or gives no answer. Click a window to open the room. With the hotel's place set under **System → Location, time and weather**, the sun stands where it really does and the rain, snow or cloud is what was measured there. Without it the sky follows the clock. It also follows the time chosen on the day chart.
- **The device**, under **System > Ports, light and console**. It has the real ports, cables only where there is a link, and the status light with its real colour and blinking. Dots on a cable are measured traffic: no reading, no dots. The lamp shines on the port you point at or choose, and otherwise on the first one with a problem. Click a port for its details, then **Port settings** to change it.
- **What flows through the device**, on **Network** (also for the time chosen under **Look back**), **Security**, **Guest gateway** and **Headend > Signals**. Lines or signals come in on the left, networks, service areas or channels go out on the right. Blue dots are measured traffic. On **Security**, red dots are threats blocked in the last 7 days. They break into sparks on the dome around the device. Click a stand to open its page.
- **The network**, under **Network > Network assets**: each switch and access point with the cables between them. Dots are measured traffic. Choose one network to see where it is carried, or type a device's MAC address to light the way to its socket. Click a piece to open it.
- **Every hotel on a globe**, on the hub's overview, at its real place, with day and night as they are now. Click a hotel for its local time and weather. The button above switches to the towers.
- **The organisation**, on the hub under **Hotels > Organisation**, and one hotel's rooms on its own page.
- **Every hotel by health**, on the hub's overview, and in the same way under **Security** and **Casting**: a tower for each hotel in a block for each region. A taller tower is a healthier hotel, and a low one has no reading. The roof has the colour of its state, and the worst 90 also have a sign. Click a tower to open the hotel.

The pictures are drawn by the viewer's own computer, so they add no work to the hotel's device. The 3D code loads only when a view opens, and drawing stops when the view is out of sight. A slow computer gets a simpler picture by itself. Without 3D support the plain view is shown. With reduced motion switched on, nothing moves. A keyboard and a screen reader reach everything that can be opened.

### Review

One list for everything the platform stopped or could not fix by itself. The menu shows how many wait. Each person sees only what their role can decide.

| Product | What lands here | Who decides |
|---|---|---|
| Security and gateway | [Blocked devices and new devices](SECURITY_GATEWAY.md#automatic-holds-and-review) | Administrators and IT technicians |
| Staff sign-in | A correct password in a browser that account never used here | Another administrator |
| Casting | A Chromecast that failed its test, was restarted, and failed again | Also the front desk |
| IPTV | A channel without a picture that was hidden, or a second device sending a picture on a channel | Administrators and content editors |

**Automatic actions** shows what sets each one off, what it does and where it stops. All start off.

- **New browsers.** The person waits on the sign-in page for up to 30 minutes and gets in as soon as a second administrator confirms. It needs two administrators to turn on. If only one is left, their sign-in is not held, so the hotel can't lock itself out. Hub sign-ins already ask for an authenticator code.
- **Casting repairs** need casting tests. A Chromecast is restarted at most once in six hours, three at a time, and never while a guest has the room.
- **Dead channels** leave the guest list after ten minutes without a picture from either source, and return after five minutes with one. Above 30% of channels nothing is hidden, because then the headend or the network has failed.
- **Only the hotel's own TV signal** remembers which device sends each channel. Phones, Samsung and Android TVs then play only that sender. LG TVs that play the stream directly are not covered, and a forged sender address isn't noticed.

- **A guest's router** that hands out addresses loses [its switch socket](PROPERTY_NETWORK_AND_CASTING.md#a-guests-own-router).
- **A guest network missing on a switch** is [added to the socket](PROPERTY_NETWORK_AND_CASTING.md#a-network-missing-on-a-switch).
- **Rooms** are [got ready for the next guest](#ready-for-guests).
- **A network change** that makes something worse is [put back](PROPERTY_NETWORK_AND_CASTING.md#watched-changes).

### Fixed by itself

**Review → Fixed by itself** counts what the platform put right without anyone this month and last: Chromecasts repaired by a restart, dark channels hidden and put back, full internet lines eased, guests' routers cut off, missing networks added, harmful network changes undone, and rooms looked after when a guest left. The monthly report shows the same figures, and the hub adds them up for every hotel.

- Only finished repairs count. A fault that ended by itself, or that staff fixed, does not.
- The staff time is an estimate: the count times the minutes you choose for one visit.
- Counting starts with this version. Before that it says **Not known**.

### Ready for guests

**Rooms and devices → Ready for guests** shows what the next guest would find in every empty room: whether the last guest's phone and Wi-Fi code are signed out, whether something still plays, whether casting was tested since, and whether the TV, the iPad and the devices' rooms are right. Open requests and orders count too. A room that wasn't tested since its last guest is **Not tested**, never ready.

**Get rooms ready automatically** starts off. Turned on, it acts when a guest leaves:

1. At once, it signs out phones and Wi-Fi that are still on and closes what plays.
2. After five minutes, it tests casting on each device, three at a time, and puts an Android TV back to sleep if it was off.
3. After half an hour, what still fails becomes one job for staff. Casting faults go to **Casting repairs** instead.

- A test shows a picture on the TV for a few seconds. LG and Samsung TVs don't say whether they were off before, so one that the test woke may stay on.
- It leaves a room alone as soon as the next guest is checked in.
- It checks devices, not cleaning. The property system still decides when a room is sold.
- It acts only on guests it saw leave. Rooms that were already empty are covered by the hours chosen under **Quality and tests**.

### History on every overview

Each overview shows the last day beside its numbers, and a chart for up to a year. The hotel saves a reading every five minutes and keeps 400 days. Readings are counts and speeds, never a room, guest or device. A gap means nothing could be read. **Show as a table** also downloads the readings.

### Live casting and rules

**Casting → Live** shows every room and the app each Chromecast has open, within about a second. Staff can change the volume, mute or stop it. Titles and guests are never shown.

**Casting → Rules** sets which apps guests may cast, a volume limit, quieter nights and how long an app may stay open. Groups of rooms can have rules of their own. A Chromecast can't refuse an app, so one that isn't allowed closes about a second after it opens. At checkout, whatever is still cast is closed.

### Casting quality and tests

**Casting → Quality and tests** scores each room out of 100 and says why: drops while a guest casts, weak Wi-Fi, slow answers, or the last test. Nothing known gives no score. A TV that is switched off never lowers it. When a quarter of the rooms drop together, no room is blamed, because the cause is shared.

**Test casting now** opens a player, shows a dark, silent clip from this server and closes it. It never interrupts a guest. It can switch the TV on.

**Test empty rooms by themselves** is off until you choose the hours. It tests three rooms at a time, leaves out rooms with a guest, a paired phone or anything playing, and stops for the day when five rooms in a row fail the same way. The automation **Repair Chromecasts that fail their test** can then restart them, at most every six hours each.

### What happened

**System → What happened** puts security, internet, TV, casting, guests and staff on one line of time, up to 31 days back. Each person sees only what their role allows. It names any source it couldn't read. A guest's device is never shown.

### Automations

**System → Automations** joins the products: when something happens in one, act in another. They run in the hotel, so they work without the internet.

| When | Then |
|---|---|
| A threat, an unknown device, an internet line, a TV or Chromecast, a fault, a guest arriving, leaving, asking or ordering, failed sign-ins, or a changed setting | Cut the device off until someone decides or for a while, restart it, show a message on lobby screens, message guests, add a job for staff, switch the room's TVs off after check-out (Android TVs, and Samsung hotel TVs whose app has Samsung's `systemcontrol` right), or email the alert list |

- New ones start on trial. They write down what they would do and do nothing. **Try it on the last 7 days** shows what would have happened.
- Each has a wait before repeating and an hourly limit. One device is restarted at most every six hours.
- An access point that stops answering is restarted [by its socket](#restart-by-the-socket).
- TVs are switched off only in a room with no other guest.
- A device under attack is never cut off, only one that causes the trouble.
- Nobody can add an action that their own role doesn't allow. Automations never change network settings or retune TVs.
- What they did is kept for 90 days.

### Live map

**Network → Overview** draws the internet lines, this device and every network. Links are as wide as their traffic. Move **Look back** to see the network at any five minutes of the last day, with what happened then. Traffic for each network needs **Security → Traffic → Live** switched on.

### Reports with charts

Every report you can download or print has charts. **Report with charts** opens it, and **Print or save as PDF** saves it with the charts in it. You find it at:

- **Network → Line use and speed**: speed, delay, lost checks, speed tests and each month's amount.
- **Network → Network assets**: equipment by type, state, model, software and place.
- **Guest gateway → Sign-in activity**: sign-ins and casting attempts by day.
- **System → Reports → Availability**: time down and days below the target for each part.
- **Audit log**: records by day, person, action and result, for what the filters show. The same page sets **how long records are kept**: guest sign-ins, requests and messages for a year and staff changes for two, unless you choose otherwise. Older ones are deleted once a day.
- **Ask Aurora**: each figure over the day or week you asked about.
- **Show as a table** under any line chart: that chart, with its average, highest and lowest.

The monthly report, the handover and **Ready to open** have their charts on the page. CSV files stay as they were, for spreadsheets, because a CSV file can't hold a chart.

### Monthly report

**System → Monthly report** puts one month next to the month before: devices online, casting, Wi-Fi use, threats and occupied rooms. **Print or save as PDF** prints only the report. Amounts are compared by the day, so an unfinished month is fair. When readings cover less than the whole month, the report says how much was measured.

### Availability and scheduled reports

**System → Reports → Availability** shows how much of the time each service, switch and access point worked, next to a target you set. The usual target is 99.5%, which allows 3.6 hours down in 30 days. Any part can have its own.

- Services are checked every 30 seconds, and switches and access points every minute. Slow counts as working.
- Time nobody could check counts as neither good nor bad. **Checked** shows how much of the time was measured.
- Records start when you upgrade and are kept for 400 days.

**Ready to open** (**System → Ready to open**) is one list to finish before the first guest arrives. It reads the hotel now: whether a network change still waits for an answer, the guest network test, internet lines, guest plans, rooms and their devices, the casting test in each room, TV channels, services, the property system, alert email, backups, threat protection, the sign-in key, administrators and the emergency message.

- **To finish** stops the opening. **Can be better** does not. **Not used** is something this hotel doesn't have.
- **Not checked** never counts as fine. The page says **Ready to open** only when every check was made and nothing is left to finish. A casting test counts for 30 days.
- It only reads. It starts no test and changes no setting. Each check links to the page where it is done. Anyone who may view the system can open it (`GET /api/ops/opening`, `system.view`).

**Handover** shows how the hotel is built, read from this server now: internet lines, networks, policies, guest Wi-Fi areas, switches, TV models and warranties. Print it or save it as a PDF. It holds no password, key or guest, but it does show the network, so give it only to people who need it.

**Equipment → Warranties** keeps what the hotel bought, with its supplier and the last day of its warranty and the maker's support. Sixty days before, a reminder appears under **Review** and in alert emails. It stays until someone says it is arranged, and a new date starts it again.

**Scheduled reports** emails a report every day, week or month to up to 20 people each. Choose what it holds: availability, incidents, guests and casting, internet, security, and meetings and events. Figures sit next to the same length of time before, and each part has a chart: by three hours, day or week. The charts are plain table cells, so mail programs that hide pictures still show them. **Look** shows the report without sending it. Reports hold counts and names of equipment, never a guest, room or device address.

They use the mail server under **Alert email**. A failed email is tried every 15 minutes, up to eight times, then waits for the next report. The page shows the reason.

### Meetings and events

**Guest gateway → Meetings and events** is a week calendar. Each event gets its own Wi-Fi code, number of devices and speed, which open before it starts and close when it ends. Print a poster with a joining code, and show today’s events on a lobby screen.

The page warns when two events share a place, or when events at the same time need more speed than the internet lines last measured. Changing an event changes everyone already online. Cancelling it ends its code.

### Switches and access points

**Network → Switches and access points** reads equipment of any brand that answers SNMP, version 2c or 3. Add one by its address, or pick one its neighbours announced.

- See sockets, speed, errors, power over Ethernet, model and software, and 30 days of answers.
- **How it is connected** draws the cables from what the switches announce.
- **Networks across the switches** shows where [a network is missing](PROPERTY_NETWORK_AND_CASTING.md#a-network-missing-on-a-switch).
- **Find a device** says which socket a TV, Chromecast or any address is plugged into.
- A switch or access point that stops answering for three checks raises an alert.

Use an SNMP account that can only read. Prefer version 3, because version 2c sends its password unencrypted.

#### Restart by the socket

An access point or Chromecast that hangs takes no orders. If its switch powers it (PoE), the switch can take the power away for 5 seconds. This starts switched off.

1. On the switch, give its SNMPv3 user write access to `pethPsePortAdminEnable` (`1.3.6.1.2.1.105.1.1.1.3`) and nothing else.
2. Open the switch under **Switches and access points**, press **Change** and tick **May restart what its sockets power**.
3. Press **Restart** on an access point. To have it done for you, start the automation **Restart access points that stop answering**. An automation that restarts a Chromecast also uses the socket when the Chromecast doesn't answer.

- It never touches a socket that leads to another switch or gives no power, nor a Chromecast's socket that carries something else too.
- An automation restarts one device at most every six hours and three on one switch in an hour, and leaves an access point alone while it still carries traffic.
- Power always goes back on. If the switch stops answering at that moment, this device keeps trying and says so.
- If the wrong socket goes dark, the option switches itself off. That means the switch numbers its sockets in an unusual way.

### Wi-Fi radio

**Network → Equipment and Wi-Fi → Wi-Fi radio** reads the hotel's own Wi-Fi controller, Cisco Meraki or UniFi, every five minutes.

- **Channels in use** draws each band with the access points on it, how full each channel is, and how many neighbours use it. Choose a bar to see its access points.
- **What to look at** names channels that were full for two hours or more in a day, channels on 2.4 GHz that disturb two others, and access points that don't answer.
- **Access points that aren't yours** lists those that copy the hotel's Wi-Fi name or are on a hotel cable. Each raises an alert and can start an automation, such as an email. Harmless neighbours are only counted, because a network's name can be a person's. This needs Meraki.

| | Cisco Meraki | UniFi 10.1 or newer |
| --- | --- | --- |
| Channel and width | Yes | Yes |
| How full the air is | Measured | Judged by the share of traffic sent again |
| Access points that aren't yours | Yes | No, UniFi doesn't pass them on |
| Change a channel | Yes, if you allow it | No, UniFi doesn't let other systems |

To connect one, press **Connect a controller** and enter an API key. A read-only account is enough to read. For UniFi, compare the certificate shown with the one in UniFi first. The key goes only to that certificate. It is stored on this device and never shown again.

**Trying another channel.** Tick **Allow channel changes from this console** first. Only channels the hotel already uses are offered, because which ones are allowed depends on the country.

- The phones on that access point reconnect, which takes a few seconds.
- After 15 minutes the new channel is kept, or the old one comes back: when the access point stays away, or the air is more than 10 points fuller.
- Without a measurement it waits up to 45 minutes, then keeps the channel and says that nobody could measure it.
- An access point changes at most once in 30 minutes, and ten at a time.

Limits: tried with pretend controllers made from the makers' published pages, **not with real access points**. Those pages were read on 2 January 2027. `[VERIFY]` with a real Meraki account that an access point on an automatic channel reports no channel of its own. Otherwise **Put back** sets it to a fixed one.

### Wi-Fi coverage

**Network → Equipment and Wi-Fi → Wi-Fi coverage** puts your access points on a drawing of each floor and colours where their Wi-Fi should be strong. Showing what is installed needs the controller connected under [Wi-Fi radio](#wi-fi-radio). Planning new ones doesn't.

1. Press **Add a floor** and choose a picture, such as a fire escape plan. Save a PDF as a picture first.
2. Press **Measure on the drawing**, click both ends of something you know the length of, and enter the metres.
3. Choose the kind of walls. Then choose each access point and click where it is. Drag it, or use the arrow keys, to move it. Press **Save**.

- Click anywhere to read the signal there and which access point it comes from. Red lines mean there is no Wi-Fi to count on.
- An access point that stops answering is left out, so you see the gap it leaves. The page reads the controller again every 30 seconds.
- **What to look at** names access points that share a channel and hear each other.
- Drawings stay on this device and in its backups. Only staff who manage the network can see them.

**Draw the walls that stand out**, such as a lift shaft, a stairwell, a kitchen or a concrete wall. Press **Draw walls**, choose what the wall is made of, and click its two ends. The next wall goes on from there. The colours show what is behind it, and suggested places go around it. Drawn walls count on top of the kind of walls you chose. If you draw every wall, choose **Open**, or they count twice.

**Count the floors above and below.** Wi-Fi also comes through the ceiling, mostly on 2.4 GHz.

1. On each floor but the lowest, choose the **Floor right under this one**.
2. On each of those drawings press **Mark a shared spot** and click the same corner, such as the lift. Every drawing needs its scale and must face the same way.

Dashed rings then show the access points of the floor right above and right below. The colours, the suggested places and **What to look at** count them. Two floors away is left out.

**Plan new access points** before you buy them, also for a hotel that has none yet:

1. Set the scale and the walls, and choose the band at the top. Plan for 5 GHz unless you have a reason not to.
2. Press **Suggest places** and click two opposite corners of the area that needs Wi-Fi. The page spreads just enough access points to make every corner good for calls, and skips what is covered already. Or press **Place one** and click.
3. Drag them to where a cable and a ceiling allow it. The colours follow. The page counts what is planned on this floor and in the hotel.
4. Once one is installed, select it and choose which one it is.

Planned ones are taken to send at the usual power below. The plan is for signal only. A ballroom or a busy lobby needs more access points than its size suggests.

**It is an estimate, not a measurement.** It uses distance, each access point's sending power, the band and the kind of walls. It knows only the walls you drew and the floors you joined. Walk the floor with a phone before you move or buy an access point.

- The loss over distance follows [ITU-R P.1238](https://www.itu.int/rec/R-REC-P.1238), with its values for commercial space and offices. The value for brick and concrete is our own choice.
- A drawn wall takes 7 dB (light), 17 dB (brick), 35 dB (concrete) or 30 dB (metal) on 5 and 6 GHz, and less on 2.4 GHz. These lie within [published ranges](https://interline.pl/Information-and-Tips/Building-Materials-and-Wi-Fi-Signal-Loss-2.4-GHz-and-5-GHz), which are wide: real walls differ a lot.
- A ceiling takes 14 dB on 2.4 GHz, 19 dB on 5 GHz and 22 dB on 6 GHz. These come from [ITU-R P.1238-8](https://www.itu.int/dms_pubrec/itu-r/rec/p/R-REC-P.1238-8-201507-S!!PDF-E.pdf), table 3, for one floor of an office: 14, 16 (5.2 GHz) and 22 (5.8 GHz). 5 GHz is the middle of two, and 6 GHz is taken as 5.8. A floor counts as 3 metres high.
- Around drawn walls, the suggestion can be an access point or two more than the best possible plan.
- "Good" starts at -67 dBm, which [Cisco Meraki asks for calls](https://documentation.meraki.com/MR/Deployment_Guides/Wireless_Voice_Deployment_Guide_(CVD)). The other two limits are our own choice.
- UniFi doesn't say how strongly an access point sends, so 14 dBm is assumed on 2.4 GHz and 18 dBm on 5 and 6 GHz.

Limits: tried with a made-up drawing and a pretend controller, never compared with a real building.

### Service areas

An area is part of the hotel with its own guest Wi-Fi: rooms, a conference floor or the lobby. Under **Guest gateway → Service areas**, give it networks, a sign-in page, plans and ways to sign in. A code made for one area does not work in another. Design as many sign-in pages as you need under **Sign-in pages**, with a live preview.

An area can also use [the brand's own sign-in page](PROPERTY_NETWORK_AND_CASTING.md#a-sign-in-page-run-by-the-hotel-brand), and show the plan and time left after sign-in instead of the hotel's website. A code can stop after a number of uses. An area can't be deleted while live codes work only there.

### Codes by text message

For a lobby, restaurant or event, where nobody has a room. Guests type their mobile number, get a six-digit code by text and sign in with it. The hotel's own [Twilio](https://www.twilio.com/) account sends the texts and pays for them.

1. In Twilio, make an **API key** for this hotel alone, so it can be cancelled alone. In Twilio's messaging settings, allow only the countries you need.
2. Under **Guest gateway → Service areas → Codes by text message**, press **Set up**. Enter the account, the key, the number or name that sends, and the countries guests' phones may be from. Press **Send a test**.
3. In a service area, tick **Code by text message** and choose the plan those guests get.

- Criminals make money from texts to expensive countries. So only the countries you choose work, each phone and each number gets three texts an hour, with half a minute between two, and the whole hotel has a limit for each day.
- A code works for ten minutes, on the phone that asked for it. Five wrong tries end it.
- The hotel keeps no number that was used to sign in, not even in a log. Guests can ask for [messages as texts](GUEST_SERVICES.md#messages-as-texts) separately, and that number is kept until check-out. Twilio keeps its own record. Where the law says you must know who used the Wi-Fi, this is **not enough by itself**.
- When texts fail, the panel says why and guests are sent to the front desk. The links table shows an area whose texts are off.

Limits: the counts and unused codes are kept in memory, so a restart clears them. The form is in the [TV's nine languages](GUEST_SERVICES.md#the-tv-in-the-guests-language) when the sign-in page offers them. The text itself is in English. Tried with a pretend Twilio, **not with a real account or phone**. Some countries refuse a name as the sender, or want it registered first `[VERIFY]`.

### Speed and data for guests

Limits come from the plan, then the access code, then the device. The most specific one wins, and a device keeps its own limit when it reconnects.

- **Plans** can hold a data allowance for each day or stay, with a slower speed or a stop when it is used up.
- [**Speeds that tune themselves**](#speeds-that-tune-themselves) lower guests' speeds only while an internet line is full.
- **Busy hours** lower the speed of chosen plans at set times.
- **Online now** shows the use of each device now and today, and changes or removes its limit.

### Speeds that tune themselves

**Guest gateway → Limits** can lower guests' top speeds while an internet line is full, and give them back after. It starts off.

- A line counts as full above 85% of its measured speed, and as slow when answers take over 2.5 times as long as usual while it is busy. It looks every five minutes.
- Each time, top speeds drop by a quarter, down to a quarter of the plan at most. After ten easy minutes they rise again. Calls and web pages use little, so mainly downloads and films in the highest quality shrink.
- Nobody goes below the speed you choose, 5 Mbps at first. You can name plans that always keep their speed, and devices without limits keep theirs.
- When the hotel runs on a smaller backup line, the same rule shares that line.
- A slow line that carries little has another fault, so guests aren't slowed for it. If the lines can't be read for 15 minutes, everyone gets the full speed.
- Turn on the nightly speed test under **Network → Line use and speed**. Without one it goes by the delay alone.

### Connected devices

**Network → Connected devices** lists everything on every network. A device on a hotel network that nobody has named shows as **Not recognised**. Name it, or cut it off for an hour. Phones make up their hardware address, so a name for one can stop matching.

### Line use and speed

**Network → Line use and speed** keeps 24 hours of delay, loss and use, and 13 months of totals for each internet line. A speed test runs when staff press the button, or nightly if they turn that on. It uses up to 3 GB and contacts `speed.cloudflare.com`. Set `SPEED_TEST_URL` to use another server.

### What fills up next

**Network → Lines and capacity → What fills up next** says when each internet line, guest address range, the storage and each switch's power will be nearly full. What is due within two months also waits under **Review**.

- A line counts as nearly full at 85%, because pages get slow before it is full. Everything else counts at 90%.
- Each week counts with its three busiest days, and one odd week doesn't bend the trend. The two dates show how sure it is.
- It needs four weeks of readings. A hotel with one internet line starts with the readings it already has. With two lines or more, each starts from new.
- A line needs a speed test, or its limit is unknown and it isn't listed.
- It continues what happened before, so it can't know about a holiday season or a renovation.

### Pause and go back in live TV

Set **TV and IPTV → Channels → Streaming to TVs and phones → Pause and go back** to 5, 15 or 30 minutes. It starts switched off. It works on TVs that play through the appliance (Samsung and Android TV) and on phones. LG TVs tune the network stream themselves, so they can't pause.

On a remote, OK pauses, left and right skip 30 seconds, and up returns to live. The minutes are kept in memory, without recording to disk. When memory runs short the oldest minutes go first, and a new channel always comes before going back. One HD channel at 8 Mbps needs about 900 MB for 15 minutes. All channels together get 3 GB at most, or 40% of the shared memory folder if that is less, so with many busy channels guests can go back less far than the setting says.

### Earlier programmes

**TV and IPTV → Channels → Earlier programmes** keeps chosen channels for 6 hours to 3 days. Guests open **Schedule** in Live TV to watch what they missed, or start the current programme again. It starts switched off.

- Record only what your TV agreement allows.
- A channel needs a programme guide and must play through the appliance. LG TVs, which tune the network stream themselves, play the recording through the appliance.
- One channel at 5 Mbps needs about 53 GB a day. The oldest goes first, and a tenth of the disk is always left free.
- Each recorded channel uses one of the channels streaming at once, all day.

### Sound languages

A channel often carries several languages. The guest presses **Down** on the TV remote for the next one, or chooses under **Sound** on their phone. The choice stays for every channel until the TV's browser restarts.

- Nothing to set up. The channel check finds the languages, and **Channels** lists them under **Plays on**. The first four are offered.
- One conversion serves everyone. Each TV receives only the language it chose.
- LG TVs that tune the network stream themselves use their own sound menu.

### Subtitles

When a channel sends subtitles, the guest presses **Up** on the TV remote to turn them on and to step through the languages. On a phone they choose under **Subtitles**. They start switched off, and the choice stays for every channel until the guest checks out.

- Nothing to set up. The channel check finds them, and **Channels** lists them under **Plays on**.
- Both kinds that broadcasters send work: teletext and pictures (DVB). Subtitles for the hard of hearing are listed separately.
- They stay on time after a pause or going back, and with earlier programmes. A remote without a subtitle key can't switch them during an earlier programme, so it uses what the guest chose in Live TV.
- The TV draws the words, so they cost the appliance almost nothing.
- Teletext in Greek, Cyrillic, Arabic and Hebrew letters isn't offered. Pictures work in every language.
- LG TVs that tune the network stream themselves use their own subtitle menu. An iPhone that can only play through Apple's own player doesn't show them.

### Films

**TV and IPTV, Guest content, Films** holds films guests rent on the room TV. Add a **Films** tile to a TV class to show them. Upload an MP4 with H.264 video, up to 4 GB. Only show films your licence allows in hotel rooms.

- Renting puts one charge on the room bill, shown only as **In-room film**. Pressing twice never bills twice. A price changed while the guest was choosing is shown again before anything is charged.
- Only a TV in a room that rented the film can open the file, with a link that stops working. A locked film asks for the PIN from **Packages** each time.
- The film continues where it stopped. What a guest watched is forgotten after they leave.

There are no subtitles or second languages yet, and a guest can't rent from the iPad.

### Announcements and offers

**TV and IPTV → Guest content → Announcements and offers** decides what the top of the TV's home screen shows. Each one can have a picture, dates, days and hours, and can open a tile such as Menus or Films.

It can be for every TV, chosen rooms, a guest group, guests by language, VIP guests, or guests who leave today or tomorrow. The last four work only on TVs that were set up with a room code. Three show at a time, the most important first. High and urgent ones also keep the screen saver off. Room tablets follow the same rules, without the picture.

The table shows how many stays saw each one and how many opened it. A stay counts once, and only from TVs set up with a room code. The saved record can't be traced to a room or guest. It also says what to change:

- No TV showed it in a day.
- It runs outside the hour when most guests look at the TV.
- Few guests open it.

A new hotel's first TV class has **Announcements banner** off. The page names the classes that hide announcements.

### Emergency message

**Rooms and devices → Emergency message** replaces what every room TV, lobby screen and room iPad shows, with sound. Guests can’t close it. The page lists the rooms it did **not** reach, so staff know where to go first. **Start a drill** marks the screen as a drill and ends after 30 minutes. A message can hold six languages.

A fire panel can start it. Under **Fire panel**, make a key and have a network relay send `POST /api/emergency/panel` with it.

This never replaces the building’s alarm. A TV that is off or on another input can’t show it, and a Chromecast keeps playing on its own input. It can’t turn the volume up. Tried in browsers only, not on real TVs or with a real fire panel.

### Channel packages and the PIN

**TV and IPTV → Channels → Packages** ticks which channel groups each TV class gets, and which ask for a PIN. The appliance checks the PIN. Five wrong tries lock that TV out for 15 minutes. An opened TV stays open until the guest leaves Live TV, or for four hours. Phones never list locked channels.

A TV names its own room, so packages decide what is offered. They are not a lock. A locked channel still travels on the TV network, so someone with their own receiver there could find it.

**What guests watch** counts minutes and tune-ins for each channel, without a room or guest. It needs the new TV app. Minutes count in steps of five.

### A new guest network with its own sign-in page

1. **Network → Networks and VLANs → Add network.** Choose guest, a port or VLAN number, the addresses and the default gateway. Leave DHCP and NAT ticked. [Every setting](PROPERTY_NETWORK_AND_CASTING.md#one-form-for-each-network) is in this form.
2. Leave **Captive portal** ticked so guests sign in first, and choose the service area under it.
3. **Network → DHCP** to add options or reserved addresses.
4. **Review**, then **Apply**. Confirm within two minutes, or the change undoes itself.
5. **Guest gateway → Service areas.** Add an area if the network needs its own page and plans.
6. **What guests get on each network**, on the same page, says whether a guest can sign in now.

### Adding a page

Add one entry to `cms/app/lib/products.ts` and its component to `cms/app/components/console/ProductPage.tsx`. A new staff route that changes something also needs a plain name in `cms/app/lib/audit.ts`. A test fails without it.

### Command line

The terminal icon in the top bar, or **Ctrl+`**, opens a command line under any page. You type straight into it. It has two tabs:

- **System shell**: the device's own Linux shell, as root. Administrators only.
- **Settings commands**: the console's commands below. They need the network permission. **System → Users and access → Command line** lists them all.

**Minimise** puts the window back behind its icon, with a green dot, and everything goes on. The next button makes it full size and back. **Close** ends the shell and what runs in it.

#### System shell

It can do anything on the device: run, stop and restart programs, edit files, install software and run scripts. `nano`, `top` and `less` work as in any terminal.

- **The usual tools are there**: `systemctl`, `journalctl`, `lsof`, `htop`, `tcpdump`, `strace`, `nmap`, `dig`, `git`, `vim`, `man` and more, and this platform’s own `hotelctl`, `docker`, `nft`, `vtysh` and `swanctl`. Install anything else with `apt update && apt install NAME`.
- **It keeps going.** A job goes on while you minimise the window, change page, reload or lose the connection. What it printed is there when you come back. A shell that nobody looks at ends after four hours. Start a longer job with `nohup`.
- **Nothing protects you here.** There is no undo, no check and no restart limit. A wrong command can stop the hotel's network or erase its data. Use the settings commands or the pages for settings: they check and undo changes, and don't lose yours when the device writes its files again.
- **An update replaces the system.** Programs you installed may have to be installed again.
- **Copy** with Ctrl+Shift+C or Cmd+C, or Ctrl+C while text is selected.
- **The audit log** shows who opened and closed a shell, and when. It doesn't show what was typed, because that can include passwords.
- **From the hub** it needs a switch at the hotel and a code each time. See [A hotel's command line from the hub](FLEET.md#a-hotels-command-line-from-the-hub).

An administrator's sign-in is now worth as much as the root key of the device. Give the role to few people, and keep **Known browsers** on so a stolen password needs approval. To remove the shell from a device, run `systemctl mask --now os-shell` in it.

On a developer's computer the shell opens in a practice container, not on the computer itself. It runs its own `systemd`, so services and logs work as on a device, but the platform’s own commands exist only on a device. It needs Docker 29 or newer.

#### Settings commands

| To | Type |
| --- | --- |
| See what is wrong | `status`, `services`, `processes`, `lines`, `ports`, `history` |
| See who has an address, and every route | `leases`, `devices`, `routes` |
| Read a log, or watch it live | `logs portal-service 50 errors`, `logs backend follow` |
| Test the way out | `ping example.com`, `lookup example.com`, `test`, `capture port2 20` |
| Read settings | `show network rules`, `show network "Guest Wi-Fi"`, `show security` |
| Change settings | `set network Offices entries 192.0.2.10`, `add network rules name=Printers from=port2 to=port5 protocol=tcp port=9100 action=accept`, `remove network rules Printers` |
| Put them to work | `changes`, `apply`, then `keep` or `undo` |
| Restart one service, or the device | `restart portal-service`, `restart device` (administrators only) |
| Reach everything else | `api get wifi/plans`, `api patch wifi/plans/ID {"name":"Fast"}` |

- **Same rules as the pages.** Each command uses the page's own request, so permissions, checks and the audit log are the same. Network edits show on the pages too, and undo themselves after two minutes unless you keep them.
- **Tab** completes commands, services and settings. The up arrow brings back a command, and **Ctrl+C** stops one. Add `| match text` or `| not text` to see only some lines.
- **Scripts.** Paste several lines at once. They stop at the first one that fails, so `apply` never runs without it.
- **Restarts have limits.** A service can restart once a minute and five times an hour. The network, the firewall and the database can't be restarted alone, because the hotel would lose its network or its data.
- **From the hub.** They work the same in a hotel's console that you opened from the hub.

## Hub

The hub's menu uses the same groups: Hotels, Casting, Guest gateway, Security, Operations and Management. See [regions, standards, devices and alert rules](FLEET.md#regions-clients-brands-and-hotels).

### Hotel staff on the hub

Create the account under **Management → Users**, choose **Site staff**, then the hotels and a role. The roles fill in the rights below, and every right can still be changed.

| Role | Rights |
|---|---|
| View only | See TVs, Chromecasts and rooms |
| Front desk | Also check a device, see guest devices, change their speed, manage access codes |
| Hotel IT | Also restart a device, allow printers, phones and scanners, and decide about blocked and new devices |
| Marketing | TV images and icons, casting page, guest page |
| Hotel manager | Everything above |

Each hotel must also allow a right on its hub page, under **Site staff at this hotel**. New rights start off. Another hotel answers "not found".

**Waiting for a decision** shows what the hotel blocked, with only the last four characters of a device address. Held staff sign-ins are answered at the hotel, so a stolen hub account can't let anyone in.

**Check** runs the hotel's own device checks and says what to try first. It returns only which checks passed, never an address. **Restart** warns that anyone watching is interrupted. The same device waits 10 minutes before another restart, and a hotel can have 20 in an hour. Both need `FLEET_REMOTE_ENABLED=1` and `FLEET_DELEGATION_ENABLED=1` at the hotel, and appear in its audit log under the staff member's name.
