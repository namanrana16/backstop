# Review 16: Astra's second pass

26 December 2026, against `33923d6`. Astra changed the spec and the code. Before it went live, one cold Sonnet reviewer read the diff and another used the screens. Both were told what changed, not who wrote it or why.

## Better, and kept as it was

- Sending or handling one event checks the state she saw. A stale click does nothing.
- "Send all" sends the oldest 1,000, and a double click can't take the next ones.
- Now and the event page are read at one point in time, so their numbers fit together.
- The database's certificate is checked. The apps' secrets aren't shown in a real workspace.
- A Custom key with a different body answers 409. A repeat that hides a changed event is a lost event.
- Small events reserve 4 KB each, which closes the gap that review 15 left open.
- "Back to results" keeps the filters. The original can be downloaded byte for byte. There is an app that times out.

## Corrected before it went live

| Finding | Now |
|---|---|
| One forged or compressed request kept a red headline for 24 hours, over "Orders app is back" too, and nothing could clear it | The list stays. The headline only leads with a compressed request until that sender gets one through |
| Migration 013 could deadlock with an event being saved. The event won and the deploy failed | It locks `sources` first. Three runs with about 430 events a second beside it: none refused, the slowest took 38 ms |
| Without a new setting in three places, checking the certificate would have cut the live site off from Supabase | Supabase's two public roots are in the code, for its own addresses only |
| Alerts had lost their link and said nothing of where to look | They begin with "Backstop" and the workspace's name |
| "100 in 10 seconds" no longer counted what was saved | It does again |
| "See alerts in Practice" opened the panel far from the alerts, or did nothing when it was open | It goes to them |
| "0 requests had a signature that doesn't match" for a second after a good one. Older than this pass | Gone at once |
| Behind a proxy that hides our address every button could answer 403 | The browser's own "same origin" is believed first |
| A lost database was logged as "Error" | The code is logged too, never the message, which can hold a whole row |
| README, `.env.example` and older parts of the spec said the opposite of the code | Corrected |

## Not changed

| Finding | Why |
|---|---|
| "Back to results" starts at the top of the list | So did "All events" before. The browser's Back returns to the place |
| Now doesn't say that a single event timed out until the app is on hold | The event's page does. It heals by itself in seconds |
| During an outage the switch says "recovers by itself after 45 minutes" | True of the switch. The line above it says 20 seconds |
| For about 5 minutes of the deploy the old worker still puts the link in real alerts | There is no real workspace on the live site |
| No command shows an app's secret again | Removing and adding the app makes a new one |
