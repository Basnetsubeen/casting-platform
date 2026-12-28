# Ask Aurora

Open **Ask Aurora** from the top bar in [Fleet](http://localhost:3080/fleet) or the [controller](http://localhost:3000/network/lines). On narrower displays use the sparkle icon. This read-only assistant uses topic matching and measured evidence. The existing controller search still handles device lookups and immediate diagnostics.

* In Fleet, select **Hotels** and choose a directory branch, brand or individual hotel before asking. List text and status filters have no effect. Other sections default to all hotels within your permissions. Select one hotel and request **Usage report** or **What needs attention?** to see guest outcomes and recommended follow-up for the last complete hours. The report separates simulated and real journey data.
* Try “How was casting this week?” and then “And today?” or select Wi-Fi, IPTV, room devices or security. The controller uses its own five-minute samples and can operate through a WAN outage. **Wi-Fi codes** requires local guest management permission and gives issue, first use, revocation and active session counts only.
* **Download report** saves a text file with the scope, timestamp, results, evidence and recommended checks. Review the scope before sharing. A cross-hotel report can name multiple hotels. Free text is classified in the browser. Only the selected topic, period and scope are sent. Up to four responses stay in memory until the panel closes.

## Interpreting the results

Averages weight reporting hotels equally. Peak is the highest individual observation. A change uses only hotels with at least 75% of expected samples in both periods. A dash is unknown. An affected reading is a sample with a problem and several readings may represent a single incident. No reduction in usage alone proves a fault. Wi-Fi code counts are independent events and can describe different cohorts.

The existing daily and weekly guest experience reports now use the same follow-up review. It selects up to three services with failures in at least two distinct hours, three or more timed-out journeys, or a rise of at least two percentage points in the failure rate. The last rule requires at least 30 completed journeys and 75% hourly coverage in each period. Review evidence with the hotel team, approve any corrective action separately, then compare the next period. This change adds no recipients or schedules. It cannot run repairs, change source code or deploy updates.

## Optional local AI

Set `AURORA_BRIEF_MODEL=1` for a local Ollama endpoint on loopback in the API's network namespace or `desktop` for Docker Desktop's host on a trusted workstation. The default is off. Use an installed `gemma3:4b` model. The API supplies predefined check names and coarse trend, coverage and recurrence categories only. It excludes questions, hotel names, exact readings, guest identifiers, raw logs and credentials. The model may choose only the first check from the supplied list. A valid choice is labelled **Checks ranked by local AI**.

Ranking runs only with multiple candidates and unmixed data. One inference can run at a time per process with a five-second minimum interval and a 4.5-second timeout. Busy, invalid and unavailable models fall back to the approved rules. The evidence, numeric results and checks always come from Aurora. Other AI integrations have separate settings.
