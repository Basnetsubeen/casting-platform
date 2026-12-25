# TV headend

Turns aerial, satellite, cable and network signals into channels for the room TVs, on the appliance itself. Open **TV and IPTV → Signals** in the hotel console. The service is `headend-service`, and the engine is [DVBlast](https://www.videolan.org/projects/dvblast.html).

## Set up channels

1. **Signals.** Choose a tuner, or a multicast address from another headend. Scan with a country list (Europe, Australia, New Zealand) or from one known frequency, which then follows the frequencies the network lists.
2. **Channels.** Pick the channels found. Give each a number, a name, an output address and, if you have one, a backup on a different input.
3. **Output.** Choose the port to the TVs, the network name, and RTP or plain UDP. TVs on other networks need [TV multicast](PROPERTY_NETWORK_AND_CASTING.md#tv-multicast-igmp).
4. Send the channels to the TV line-up. They then appear under **TV and IPTV → Channels**, where they can be grouped.

## What it does by itself

- Checks lock, tables, missing packets and transport errors on every input, and keeps a day of signal history.
- Moves a channel to its backup after 1.5 seconds without a picture. It returns after a full minute of good signal, and stops switching after six moves so a poor signal can't flap.
- Restarts a failed engine with growing waits of 2 to 60 seconds.
- Refuses an output that would loop back into one of its own inputs, two channels on one address, or two inputs on one tuner.

## Limits

- Tested with generated network signals only. No real tuner, dish, aerial or decoder card has been connected.
- A decoder card needs a module slot (CAM) on the tuner. Its menu can be opened from **TV cards**.
- No radio-frequency output to old TVs, and no single-cable satellite (SCR or Unicable).
- Channel rights and card terms are the hotel's responsibility.

Try it on a laptop with the [local IPTV simulator](RUNNING_AND_TESTING.md#local-iptv-headend-on-docker-desktop). Tests: `cd headend-service && npm test`.
