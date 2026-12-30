# Room orders, bills, messages and lobby screens

| Page | What it does |
|---|---|
| **Rooms and devices → Room board** | Every room at a glance: guest, TV, casting, orders and requests |
| **Rooms and devices → Orders and bills → Room orders** | Orders from the TV or iPad, from new to delivered |
| **Rooms and devices → Orders and bills → Minibar** | What guests took, what to refill, and what housekeeping found missing |
| **Rooms and devices → Orders and bills → Check-outs** | Guests who checked out on the TV, and those who need a hand |
| **Rooms and devices → Messages → Send** | Write to one room, a group or everyone, from saved templates |
| **Rooms and devices → Messages → Automatic** | What every guest is told at the same point of the stay |
| **TV and IPTV → Lobby screens** | Pictures, videos and urgent messages outside the rooms |
| **TV and IPTV → Waiting actions** | TV actions that run when the TV is next on, or at a quiet hour |
| **TV and IPTV → Channels** | Channel groups, and a note when two channels share a name or address |
| **System → Location, time and weather** | The hotel's time zone, used for schedules and clocks, and a world clock for the TV's weather screen |

## Room orders

Under **Hotel menus**, turn on ordering for a menu and give its items prices. Guests then order from the TV or iPad. Cancelling on the TV takes two presses, so a repeated OK can't cancel a new order. **Guest gateway → Room charges** shows whether each charge reached the guest's bill. Posting needs a connected property system. There are no card payments.

## The bill and check-out on the TV

Choose this under **System → Property system → The bill on the room TV**. It starts off. It needs a FIAS or Oracle Hospitality connection whose interface allows bill view and remote check-out.

- The bill comes from the property system each time it is opened, and is never stored here. Only a TV set up with a room code shows it, and never over the guest Wi-Fi. Anyone in the room can open it.
- If one line can't be read, the TV shows no bill and sends the guest to reception.
- Check-out appears on the last day, when nothing is still being ordered or billed. It takes a second yes, with the total on the screen.
- FIAS sends the total the guest saw, and the property system refuses it when the bill has changed. With Oracle Hospitality, check-out works only when nothing is left to pay.
- "Checked out" means the property system said the guest has left. When it doesn't answer, or doesn't finish within three minutes, the guest is told to ask reception and the room appears under **Needs you**. Nothing is tried twice by itself.

## Minibar

Under **Hotel menus**, mark a menu as the minibar and give its items prices. Guests add what they took on the TV or iPad, and it goes on the room bill at once. Housekeeping can record what is missing too. If the guest has left, the charge waits under **Room charges** for someone to decide. **Minibar** lists what to put back in each room, and what to take along in total.

## Questions and automatic messages

Give a message up to four answers, and the guest picks one with the remote. **Messages → Send** shows the answers until the guest leaves.

**Messages → Automatic** sends a message every evening, the day before a guest leaves, or the day they leave. Each guest gets each one once a day at most. A server that was off at that time still sends within two hours. Later than that, it skips the day.

## Lobby screens

Open the guest pages address with `?view=screen` on the screen's browser. Add the screen under **Lobby screens**, which gives a 6-digit code. Enter it on the screen with the number keys and press OK, then choose what it plays. An urgent message covers the screen until it is cleared.

## Waiting TV actions

An action runs when the TV is next on, or at a quiet hour. It only works on TVs the platform can control. LG and Samsung sets can be checked but not controlled.

## Not included

Paid films, SMS, phone ordering, kitchen printers and card payments.
