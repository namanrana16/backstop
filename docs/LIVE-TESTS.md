# Testing the live site without using up the free plans

Two commands and one short list for hands. All of it uses one practice store, which is used again each time.

| When | What | Takes |
|---|---|---|
| After every deploy | `npm run live` | 5 requests, stores nothing |
| Once after the last change, once shortly before handing in | `npm run live -- full` | about 1 to 3 minutes |
| Once, for the list below | `npm run live -- full --keep` | the same, and its events stay |

`full` stops at the first limit it meets (429), makes at most 120 requests of its own plus one to empty the store, and refuses a fourth run in 24 hours. It empties the store at the end, also after a failure or Ctrl+C. If the terminal was closed instead, press "Start over" in the store.

`.live-test.json` holds the store's link and the times of past runs, on this computer only. Keep it, or the next run uses up another of the 30 stores one connection gets in 24 hours.

## What `full` checks

One outage and one burst of 100 serve most of these.

- An app that is down gets its events by itself once it is back, and the other app got them before that.
- Every try is on the event's page, with its status and how long it took. The body is kept as it came.
- 100 events in 10 seconds: all accepted, all in the database, also while one app turns them all down.
- The alert has the right number, and she gets one message, not a hundred. One press sends them all again. One event is opened to see that the other app didn't get it twice.
- A 401 is told after the second one, about 20 seconds, and "Try now" delivers what waited.
- A wrong signature is refused, a repeat is one event, a compressed body is refused. Now lists what was refused. A Custom key can't be used again for a different body.
- Alerts don't carry the store's link. The one they have leads a device that opened the store straight there, and tells anyone else nothing.

## By hand, once

Run `full --keep`, open the link it prints, and close the tab afterwards.

1. **Phone**: the page fits, the headline makes sense by itself, an event opens and Back returns to the same place.
2. **Two devices**: press "Simulate an outage" on one and watch the other. It follows without a reload.
3. **Offline**: turn on flight mode. The page stays and says it is out of date. Turn it off and it catches up.
4. **Keyboard**: Tab to an event, open it, send it again, and load older events. The focus is never lost.
5. **The way back**: close the tab and open the front page. It offers the store. Then press "Open this store" beside an alert in Practice.
6. Press "Start over".

## What it costs

Measured on 26 December 2026 with a local copy of the site, worker and database. The hosts' own meters will differ somewhat.

| | One `full` run | Free each month | Runs that would take |
|---|---|---|---|
| Vercel function calls | about 480 | 1,000,000 | 2,000 |
| Vercel active CPU | about 3 seconds | 4 hours | 4,800 |
| Supabase traffic out | about 1.7 MB | 5 GB | 2,900 |

So the tests are not what uses up the plans. These are:

- **The worker, all day.** It asks the database for work every second, also when there is none. That is about 24 MB a day out of Supabase, or 0.7 GB of the 5 GB a month. Before it learned to ask less when it is quiet, it was 3 GB. The number of stores doesn't change it.
- **An open Backstop tab.** This is the one to watch. It asks every 2 seconds while it is visible: 1,800 calls and about 27 MB out of Supabase an hour, as much traffic as 16 full runs. Close tabs you aren't using.
- **Railway's trial.** It is $5 once, for 30 days, and the project was made on 23 December. After about 22 January the worker stops, and then nothing is delivered. See to it before then if the site must stay up.
- **Pushing to `dev-1`.** Every push builds the site and restarts the worker. Push once, when a set of changes is ready.
