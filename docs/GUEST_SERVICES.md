# Room orders, bills, messages and lobby screens

| Page | What it does |
|---|---|
| **Rooms and devices → Room board** | Every room at a glance: guest, TV, casting, orders and requests |
| **Rooms and devices → Orders and bills → Room orders** | Orders from the TV, iPad or guest's phone, from new to delivered |
| **Rooms and devices → Orders and bills → Minibar** | What guests took, what to refill, and what housekeeping found missing |
| **Rooms and devices → Orders and bills → Check-outs** | Guests who checked out on the TV, and those who need a hand |
| **Rooms and devices → Messages → Send** | Write to one room, a group or everyone, from saved templates |
| **Rooms and devices → Messages → Automatic** | What every guest is told at the same point of the stay |
| **TV and IPTV → Lobby screens** | Pictures, videos and urgent messages outside the rooms |
| **TV and IPTV → Waiting actions** | TV actions that run when the TV is next on, or at a quiet hour |
| **TV and IPTV → Channels** | Channel groups, and a note when two channels share a name or address |
| **Rooms and devices → Calls → Phone calls** | Calls from the guest's own phone, through your phone system |
| **System → Location, time and weather** | The hotel's place and time zone, used for the weather, schedules, clocks and [3D views](CONSOLE.md#3d-views), and a world clock for the TV's weather screen |

## Room orders

Under **Hotel menus**, turn on ordering for a menu and give its items prices. Guests then order from the TV or iPad, or from [their own phone](#ordering-from-the-guests-phone). Cancelling on the TV takes two presses, so a repeated OK can't cancel a new order. **Guest gateway → Room charges** shows whether each charge reached the guest's bill. Posting needs a connected property system. There are no card payments.

### Ordering from the guest's phone

Turn on **Room orders → Let guests order from their own phone**. It is off at first. The room TV then shows a code under **Dining**. The guest scans it on the hotel Wi-Fi, and can:

- order from every menu that takes orders, with a note for the kitchen, such as an allergy
- add what they took from the minibar
- follow an order, and take it back until the kitchen starts it
- send requests, and write to reception

Orders appear with everyone else's, marked **on a phone**, and the TV and iPad show them too. The phone page is in the phone's own language when it is one of the [TV's nine](#the-tv-in-the-guests-language).

- **Being able to see the room's TV is the proof.** A room number or a Wi-Fi address opens nothing. Each code works for ten minutes, and the TV replaces it halfway.
- A phone stays connected for a day, or until check-out. Then it has to scan again. Anyone who scanned the code can order to the room until then, so the TV shows every order.
- The phone never shows the guest's name, messages or bill, and can't check out, set a wake-up call or control the TV.
- Turning the setting off stops every phone at once.
- The TV must be set up for its room with a code from **Rooms and devices → Devices → Room iPads**, and the address in the TV's casting settings must be one that guests' phones can open.

Limits: tried in a browser at phone size, not with a real phone and TV.

### Messages as texts

For a guest who isn't in front of the TV: the taxi is here, the room is ready, dinner moved to eight. Turn on **Rooms and devices → Messages → Send → Messages as texts**. It is off at first.

It needs the hotel's Twilio account under [Codes by text message](CONSOLE.md#codes-by-text-message), and [ordering from the guest's phone](#ordering-from-the-guests-phone), because the guest gives the number on that page. They type it, get a code by text and enter the code. From then on each message to their room is also a text, whoever sends it: staff, an automatic message or an automation.

- **Only a confirmed number gets texts**, so nobody can sign up someone else. A new code for the same number or room is limited to three an hour.
- The number is deleted at check-out, when the guest presses **Stop the texts**, when they answer STOP, and when you turn this off. Staff never see it, and the phone page shows its last three digits. Backups made during the stay hold it until they expire. Twilio keeps its own record.
- A text is cut at 320 characters and points to the TV for the rest, and for a question with answers to pick.
- Each message is sent once, within about ten seconds. If Twilio doesn't take it, it isn't tried again. The TV always has it. Don't use texts for emergencies.
- Guests' texts stop at four fifths of the day's limit, so Wi-Fi codes still go out.

Limits: tried with a pretend Twilio, not with a real account or phone.

### Kitchen printers

Under **Room orders → Kitchen printers**, add a receipt printer by its address on the hotel network. New orders and cancellations print by themselves. Choose which menus print where, and press **Test** to print a sample.

- The printer must speak ESC/POS on port 9100 to 9109, which most network receipt printers do. It is asked whether it has paper and is ready before anything is sent.
- An order that hasn't printed after two minutes appears under **Needs you**. **Print** on an order prints it again.
- If the printer stops answering halfway, the order prints again later, marked **MAY BE A COPY**.

### A till

**Rooms and devices → Orders and bills → Till** sends every new order to the restaurant's till, and every cancellation. The till's supplier has to accept the format below, or put a small converter in between.

1. Enter the address the supplier gives you. It must be on the internet and start with `https://`.
2. Choose who puts orders on the room bill, this system or the till. If both do, guests pay twice.
3. Give the supplier the signing secret. It is shown once.
4. Enter each dish's till code on **Menus**, then choose **Send a test**.

The till gets a `POST` with JSON. No guest name is sent.

```json
{"event":"order.placed","order":{"id":"…","number":12,"room":"1207","placedAt":"…","dueAt":"…","note":"","currency":"EUR","total":2400,"bill":"hotel","lines":[{"code":"4711","name":"Club sandwich","quantity":2,"price":1200}]}}
```

- Amounts are in cents. `event` is `order.placed`, `order.cancelled` or `test`. `bill` says who charges the room, `hotel` or `till`.
- `x-signature` is `t=<seconds>,v1=<hex>`. The hex is the HMAC-SHA256 of `<seconds>.<body>` with the secret. Refuse a wrong one, or one older than five minutes.
- `idempotency-key` stays the same when an order is sent again. Take each key once.
- Any 2xx answer means the till has it. `400`, `409` and `422` mean this order is not wanted, and the next one is still sent. After anything else, all orders wait and are tried again.
- After two minutes without success, **Needs review** says so. If the till bills and never confirmed an order, the charge waits for a person instead of being made twice.

## The bill and check-out on the TV

Choose this under **System → Property system → The bill on the room TV**. It starts off. It needs a FIAS or Oracle Hospitality connection whose interface allows bill view and remote check-out.

- The bill comes from the property system each time it is opened, and is never stored here. Only a TV set up with a room code shows it, and never over the guest Wi-Fi. Anyone in the room can open it.
- If one line can't be read, the TV shows no bill and sends the guest to reception.
- Check-out appears on the last day, when nothing is still being ordered or billed. It takes a second yes, with the total on the screen.
- FIAS sends the total the guest saw, and the property system refuses it when the bill has changed. With Oracle Hospitality, check-out works only when nothing is left to pay.
- "Checked out" means the property system said the guest has left. When it doesn't answer, or doesn't finish within three minutes, the guest is told to ask reception and the room appears under **Needs you**. Nothing is tried twice by itself.

## Minibar

Under **Hotel menus**, mark a menu as the minibar and give its items prices. Guests add what they took on the TV or iPad, and it goes on the room bill at once. Housekeeping can record what is missing too. If the guest has left, the charge waits under **Room charges** for someone to decide. **Minibar** lists what to put back in each room, and what to take along in total.

## Bookings

Guests book a treatment, a table or a court at a free time, on the room TV under **Guest services**, on the room iPad under **Hotel → Book a time**, and on their own phone where that is on. Staff set it up under **Rooms and devices → Orders and bills → Bookings**: days and hours, how long it takes, how many people at once, how far ahead, and how late a guest may still book. The same page shows who comes when, and staff can book there for a guest or for someone who isn't staying.

- A guest sees only times that are still free for their number of people and end before they leave. Two guests can't get the same last place.
- A stay has at most five bookings ahead of it. Guests can cancel their own until it starts.
- An hour before, the room gets a reminder in the guest's language. If staff cancel, the guest gets a message too.
- A booking moves with a guest who changes room, if the property system sends a reservation number. It is deleted 30 days after its time.
- Turning an offer off hides it from guests and keeps what is booked.

Nothing goes on the bill. Write the price in the description and charge it as usual. There is no link to a spa or restaurant system.

## Parcels and lost property

Under **Rooms and devices → Guests and rooms → Parcels and lost property**.

- **A parcel for a guest who is here:** give the room number. The TV tells the guest at once, in their language, and again on the last day of the stay if it still waits. The message does not say who sent it. It follows a guest who changes room, if the property system sends a reservation number.
- **A parcel for someone who arrives later:** write the name on it. When a guest with that last name is checked in, the list offers their room. Staff decide, because two guests can share a name.
- **Something found in the hotel:** write what it is, where it was and where it is kept. Nobody is told automatically. The list shows when the date to keep it has passed. Choose that date by local law.
- **Handing over** records what happened, when and by whom. That record is deleted after 180 days. Anything still waiting is never deleted.

## Housekeeping

**Housekeeping** shows which rooms are to be cleaned, clean or inspected. A room is to be cleaned again when its guest leaves, and each morning of a stay. Until someone marks a room it says **Not marked yet**.

Under **Staff codes**, give each person their own code of six digits. On the room TV they choose **Guest services → Hotel staff** and can then mark the room, record what is missing from the minibar, say it is refilled, and test the TV's connection. It works in empty rooms too.

- Only a TV set up with a room code has this. Five wrong codes stop that TV for 15 minutes.
- The screen closes after two minutes without a key. Removing someone stops their code at once.
- The screen never shows the guest's name.
- With a FIAS or Oracle Hospitality property system, turn on **Tell the property system when housekeeping marks a room** under **System → Property system**. A FIAS system doesn't confirm it, so check one room first. Oracle does: a room it refuses is named on that page and isn't sent again. The hotel's Oracle application needs the Housekeeping API.

**Test this TV's connection** measures how fast the TV gets data from the hotel's server, for ten seconds at most. The last result shows under **Room iPads**, next to the TV. It says nothing about the internet line.

## Photos for a group

Under **Messages → Guest groups**, choose photos from the media library for a wedding, tour or conference. They show on the group's TVs under **Guest services** until each room checks out. A photo chosen for a group leaves the gallery every room has, even after the group is deleted. Change that per photo in the media library.

Like every uploaded picture, a photo opens for anyone on the hotel network who has its exact address, which can't be guessed.

## News

Under **System → Location, time and weather**, add up to three public news feeds (RSS or Atom). The weather screen shows their newest headlines. Headlines older than two days, or from a feed that hasn't answered for six hours, are left out. Check that the publisher allows showing them in a hotel.

## Questions and automatic messages

Give a message up to four answers, and the guest picks one with the remote. **Messages → Send** shows the answers until the guest leaves.

**Messages → Automatic** sends a message every evening, the day before a guest leaves, or the day they leave. Each guest gets each one once a day at most. A server that was off at that time still sends within two hours. Later than that, it skips the day.

### Messages in the guest's language

Under **In other languages**, add the same message in any of 18 languages. It is there when you write to rooms, answer a room's iPad, save a template or set up an automatic message. The list starts with the languages of the guests in the hotel now.

- Each guest gets the language their booking names, as the property system sends it. Everyone else, and every guest without a language, gets the message above it.
- Nothing is translated for you. Have someone who speaks the language check the words, above all for anything about safety.
- The answers a guest can pick stay as you typed them, so the front desk can read the reply.
- [Messages as texts](#messages-as-texts) use the same words. A text in Chinese, Arabic or another script of its own fits fewer characters, so it costs more.

Limits: messages that an [automation](CONSOLE.md#automations) sends have one language only.

## Lobby screens

Open the guest pages address with `?view=screen` on the screen's browser. Add the screen under **Lobby screens**, which gives a 6-digit code. Enter it on the screen with the number keys and press OK, then choose what it plays. An urgent message covers the screen until it is cleared.

## Waiting TV actions

An action runs when the TV is next on, or at a quiet hour. It only works on TVs the platform can control. LG and Samsung sets can be checked but not controlled.

## Alarms that switch the TV on

A guest sets an alarm with the **Wake-up call** tile on the TV, or asks reception, who sets it under **Rooms and devices → Calls → Wake-up calls**. Half a minute before it rings, the hotel switches the room's TVs on. The alarm then shows and sounds on the TV until the guest stops it or snoozes. If a TV gives no answer it is tried three times.

- LG and Samsung TVs need **wake on LAN** allowed in their own menu. A TV that is unplugged or switched off at the wall can't be woken.
- The volume is not changed. If the guest left the hotel's screens for another app or input, the alarm isn't seen there, so keep the front desk's own list for guests who must not oversleep.
- Not tried on real TVs yet.

## Phone calls

A **Phone calls** tile shows a QR code on the TV. The guest scans it and calls from their own phone, through the hotel's phone system. The TV also shows the room's extension, numbers such as reception, and your note about prices.

1. Under **Rooms and devices → Calls → Phone calls → Settings**, choose 3CX, 8x8 or another system, and tick **Show phone calls on the TVs and iPads**.
2. Give it a **link for every room**, a **code for one room**, or both:
   - *Link for every room*: a page anyone may open, such as a 3CX call link of reception or a ring group. No app is needed `[VERIFY with your 3CX version]`.
   - *Code for one room*: the link inside the set-up code your phone system makes for that room's extension. It signs the guest's phone in as that room, for calls to other rooms and outside.
3. Add the **Phone calls** tile to a TV class and publish it.

- **Calls, prices and call limits belong to the phone system** and its contract. "Guests can call" only changes the words on the TV. Set limits for calls abroad in the phone system, or a guest can run up a bill.
- A room's code belongs to one stay. The TV stops showing it at check-out, and the page asks you to renew it. The departed guest's phone may still be signed in: **sign it out in the phone system**.
- 3CX set-up codes work once and only for a limited time, so make a new one for each guest `[VERIFY]`. For 8x8 no set-up by code was found: use a link, or its app with an account you give.
- A code can sign a phone in, so it is never shown in the console again, only on that room's paired TV.
- The TV tells guests to use the room phone or their mobile network in an emergency.
- Not tried with a real 3CX or 8x8 account. The room iPad shows the same code and numbers under **Hotel → Phone**, with the same rule: a room's own code is for one stay.

## Not included

Card payments.

## The TV in the guest's language

The room TV speaks English, German, French, Spanish, Italian, Portuguese, Chinese, Japanese and Korean. It uses, in this order:

1. What the guest chose with the language button on the home screen. This ends with the stay.
2. The language on the booking, if the property system sends one.
3. **Language of the menus** in the room's TV class.

Texts the hotel wrote, such as menus, messages and offers, stay as written. Tiles and requests with a common name, such as "Extra towels", are translated. Staff screens stay in English. Native speakers have not checked the translations.

The room iPad speaks the same languages, in the same order, with its own language button. A choice on one screen does not change the other.

## Larger text on the TV

**Larger text** beside the language button makes the words on the room TV a quarter larger and the grey ones as bright as the rest, until the guest checks out or chooses **Normal text**. A TV that restarts keeps it. The welcome headline gets smaller instead, so everything still fits, and the casting page grows less because it is full already. It does not change the room iPad or the guest's phone, which have their own setting. The TV does not read the screen aloud.

## Writing to reception

**Guest services → Write to reception** opens a keyboard for the remote. It shows only where the hotel offers at least one request. The message arrives with the other guest requests under **iPads and TVs**, where staff can answer on the TV and complete it. More text joins the same message until staff complete it. Alerts say only that a guest wrote, and the text is deleted when the stay ends. The keyboard has Latin letters only.
