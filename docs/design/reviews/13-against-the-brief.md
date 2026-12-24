# Review 13: version 1.0 against the brief

25 December 2026. Commit `89a4e08` (tag `v1.0`). Two cold Sonnet reviewers, each with its own copy: one assessed the product in a browser with only the brief in hand, on a laptop and a phone. The other attacked the engine and security. The main session ran the integration, alert and whole-day scenarios again, and checked each finding before accepting it.

**Before any change:** 701 tests passed twice. 162 signed events went through a whole day with the app's server and our worker switched off in turn, and every one reached both apps. No way was found to lose an accepted event, or into another store.

## Accepted

| Finding | What it was | Now |
|---|---|---|
| The Events page never updated itself | The rule for asking again was written in place, so it was a new function each time the page was drawn, twice a second. Every time the 2 seconds started over. It had been so since the first version of the screens, and no test opens a browser | One function that stays the same. New events show up after about 2 seconds |
| A full practice store read "All quiet" | Senders were hearing 429, and nothing wrote that down | Now says that an event was turned away, when, which limit it was and what helps. Migration 012 |
| "Orders app is back" went out while it gave newer events no answer | The message only held back for a refusal. Waiting for longer would have lost it for one stubborn event (review 12) | It goes out, but says "was on hold", and that newer events aren't being taken |
| That message counted too few if she sent one again meanwhile | Sending again moves an event to the end of the line | Its tries say whether it had waited |
| A second hold that ended while the message was on its way was never told | All holds were marked as told, not those in the message | Only those in the message |
| One practice store could fill the database by sending again all day | Every try is kept, and no limit counted them. Real stores share that database | 5,000 tries caused by the buttons in a store |
| "Change it here too" in a practice store, where nobody can | The same words for both kinds of store | Each says who can do what, and where |
| "Look for it in Custom's own list of deliveries" | Custom is a script of her own | "Have it send less at a time" |
| "Copy 24 customers", of whom 22 need nothing any more | The list has a state for each, but the button didn't say so | "Copy all 24, each with its state" |
| An order behind a hold was "on its way" | | "Still waiting" |
| Two customers with the same order number | Four digits, and a hundred at once | Six digits |
| A type of 600 letters filled the screen | | Three lines |
| "Queued until the worker returns" | Our words, not hers | "Saved here until we are sending again" |

Three faults the tests had missed now have a test: holds marked as told too early, an hour of tries that never ended, and a removed app that was still on hold.

## Not changed

| Finding | Why |
|---|---|
| After "I've handled these" the customer's row shows only the accepted order | That is what the question says it does. The event page keeps the rest |
| An unknown workspace link answers 200 | The page itself says that it doesn't exist. The API answers 404 |
| Counting what waited costs 84 ms a second with 50,000 waiting events, for up to 10 minutes after a hold | Real, but far from this load. It no longer goes on after the message was given up |
| Unknown bodies are all called "custom" | We don't know more about them |

## From a cold review of these changes

| Finding | Outcome |
|---|---|
| "Start over" at the same moment as a refusal left "turned away" on an empty store | Accepted, with a test |
| Our own retries counted towards the 5,000, so the buttons could refuse someone who had pressed nothing | Accepted. Only tries that the buttons cause count |
| "This store is full", while smaller events still fit | Accepted. "Too little room left" |
| Two conditions without a test | Accepted. Both have one |
| An event she handled before a hold, and sent again right after it, is counted as one that waited | **Not changed.** Only if it had never been answered. The spec says so |

It opened the Events page in Chromium with a store that was empty, one page and two pages: new events appear, and typing, focus and the filter aren't disturbed.

## Our own mistake

During the reviews the main session stopped the test database that the reviewers were using. Both were told, and nothing from those minutes counts above.
