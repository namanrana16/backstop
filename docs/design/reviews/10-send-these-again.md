# Review 10: events by time, and sending those again

24 December 2026. The first plan was to send any stretch of time again, also events the app had accepted. Naman narrowed it to events Backstop knows weren't accepted, and asked for the rest to be written down as a design (spec 5.6). Trying the first plan on the engine showed why: 1,000 old copies went out before a new payment, and three failed copies put a healthy app on hold.

## Found by Naman's questions, before the review

| Question | What it showed |
|---|---|
| Does a new failure stop her press? | Yes. The first version used the list version that Now uses, so an app that kept turning things down would have refused every press. It now sends what she saw and leaves the rest |
| Is the count really using an index? | No. It read all 50,000 events, and was only quick because they were in memory. The workspace was missing from the join. Now 4 ms, on an index |
| How long is the lane locked? | On tables without statistics, 1,000 events took over 15 seconds, because the database chose the list again for every row. Now under 100 ms |

## Found by a cold Sonnet review

| Finding | Outcome |
|---|---|
| After a filter changed, the button showed the old count for a moment and would have sent the new filter | Accepted. No button until the count belongs to the filter |
| An answer still being written down could be sent without having been counted. Our own integration run then hit it: 59 shown, 60 sent | Accepted. The cut-off is now the newest failure she saw, and those times are taken under the lane's lock. 12 of 12 presses matched after that, with 20 events a second failing |
| The test for "never what was accepted" passed without the rule it tests | Accepted. It fails now |
| 31 February was read as 3 March, which would widen what is sent | Accepted. Refused |
| A half-cleared date kept filtering, unseen | Accepted. The box goes back to the date in use |
| "At most 100 seconds" isn't true for a slow app | Accepted. Reworded |
| The replay design: a waiting retry could block it for ever, the same loss couldn't be replayed twice, and 408, 425 and 409 were treated as failures | Accepted. All three changed in 5.6 |
| When clocks go back, the second pass of the repeated hour can't be picked | **Not changed.** The browser's own date box can't express it. The spec says so |

Also found on the way: two quick filter changes lost the first one. That was there before.

## Found by a cold Sonnet that played Riya in a browser, with no instructions

It did all eight jobs, on a laptop, on a phone and with the keyboard only. No event was lost or sent to the wrong app. It did find sentences that weren't true:

| What the page said | Outcome |
|---|---|
| A customer with two orders: "#4279, #5756, Turned down, 422". The app had accepted #5756. Sending part of a list again makes this common | Accepted. Each order has its own state, also in the copied list |
| "Orders app is back" after she handled an event by hand, while the app was still saying no | Accepted. Not if its last answer was a no |
| "Nobody is waiting", with an event on its way | Accepted. It says what happened to the late ones |
| "7 events arrived late". They arrived on time and were accepted late | Accepted |
| "Sent when something needs her" | Accepted |
| No button under Needs you until an app is chosen, and nothing says so | Accepted. It says so |
| "Handled" can only be undone by sending again | **Not changed.** That is what undoing it means: we stopped sending |
| On a phone, the practice sheet covers over half the screen | **Not changed.** The headline stays visible above it, as planned |

## Found by a last cold Sonnet, on both changes together

| Finding | Outcome |
|---|---|
| With more than 1,000, a second press on the same page sends the next ones | **Not changed**, but the text said otherwise. She had seen them, and none goes twice |
| A turned-down event without an order number, beside an accepted order, read "No order number / #5756 accepted late" | Accepted. It says "An event with no order number" |
| The replay design would have sent copies while an app had asked us to wait, and didn't say how a batch is stopped, closed, or refused while another runs | Accepted. All in 5.6 now |
| While a new site runs with an old worker, a failure can still slip past the count | **Not changed.** It lasts minutes, during a deploy, and sends an event that needed sending |

## Runs against the real site and worker

- **Integration:** 8 presses at once, an app that keeps failing, the worker killed in the middle of a batch, a payment behind 200 older events, and an app that is down when they are sent again.
- **Regression:** the whole suite, and the browser checks of every earlier change.
- **A day at a store:** 162 signed events from three senders. Repeats and a forgery, the app's server switched off for a minute, our worker killed, a bad deploy, a 429 and a slow app. Every accepted event reached both apps. One went twice on purpose, and two because the slow app didn't answer in time.
- **The database stopped in the middle of traffic:** senders heard 503, sent again, and nothing was lost.
