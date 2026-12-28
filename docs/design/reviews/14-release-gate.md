# Review 14: the release gate, and what it changed

25 December 2026. Commit `2b749c6`. Four cold Sonnet reviewers, each with its own copy and database, took security, the engine, the screens and the documents. After the fixes, one reviewed the changed rules before any code, two the code, one after the other, and one used the result in a browser. The main session checked every finding before accepting it.

**Before any change:** 727 tests passed. The database was killed in the middle of 200 events: 149 were accepted, 149 were there afterwards, and all 298 copies arrived. About 40 faults were put into the code on purpose, and the tests caught all but one. No way was found to lose an accepted event, or into another store.

## Accepted

| Finding | What it was | Now |
|---|---|---|
| Silence for up to an hour after "I've handled these" | A was fixed, B handled, C turned down. B's all-clear was waiting its hour, and that held back the message about C | Once she has dealt with the earlier ones, a new one is told. Spec 5.4 |
| "Turned down 2 events", when it was 100 | The message went out after the first two | It waits 15 seconds for the rest |
| The headline told of an old outage after 100 events had been turned down and sent again since | An ended hold always came first, and every late event was added to it | What went wrong last comes first, then the hold with its own count. One failed try is not enough for that. Spec 4 |
| A red headline, and below it "1 event on the way" | A refusal is an alert after two answers. A hold needs two events | "1 event safe here", with the last answer |
| A false payment could pass for Stripe's | Anyone with the Custom address can send a body that looks like one, and we sign it. Connect said to read the type in the body | Connect and the README say to check `backstop-source` first |
| "Try now" got around the limit on repeated tries | On an app that isn't on hold it counted as our own retry, so one visitor could fill the database that real stores share | It counts as made by hand |
| Six visitors could keep all others from sending samples for a week | The space of all practice stores is shared | Over 240 of the 300 MB, a store unseen for a day is removed |
| The signature carried the worker's own time | A clock 5 minutes off would make every app refuse every event | The database's time |
| An email address of 200 letters made Now wider than the screen | The table grew with it | It breaks |
| Offline, a link led to the browser's error page, and a filter showed the rows of the one before | | Links wait, and the list says that it can't be fetched |
| After "Show 50 older events" the keyboard started below them | | It goes on at the first new one |
| A date in the year 0000 answered 500 | | 400 |
| Session exports kept workspace links, `--secret` values and more, and the check said that there were none | | They are found now. What isn't is in `ai/sessions/README.md` |
| An app that never ends its answer | The code was right, but no test would have noticed | A test |

Also corrected: "Try now" doesn't end a wait that the app asked for, the checks of a held app do count towards the 5,000, and the worker takes up to 12 seconds to stop. The README said that no message goes out in the first 30 minutes, which isn't so for an app that answers 401 or 404.

## Not changed

| Finding | Why |
|---|---|
| An app that keeps going up and down gets no message about its holds | The overdue message goes out after 30 minutes |
| 407 counts as trouble, not as turned down | `fetch` reports it as a network error. The event is kept and tried again |
| `remove-app` refuses while the app is busy | Said in the README. Removing it in the middle of a send would lose the answer |
| "1 event marked as handled" after the second one | It reports that press |
| `password: "must be at least 8 characters"` is redacted | Too much is better than too little |
| Sending again everything that an app accepted and then lost, old events for a new app, and events of some types only | Left out on purpose. Section 5.6 and the README say so |

## Our own mistakes

- A clamp on the event page cut off long email addresses, which are what she needs there. The browser review found it, and it is gone.
- The first fix of the headline only counted the two kinds apart. It still told of the wrong one first.
- The second went by when an alert had opened, and an alert can be older than the hold. The last review built two sequences that got past it. Now it is asked of each event, and both sequences are tests.
- The first version of the export's cookie rule looked only at the first cookie. The same review found that.

The last changes, to these two and to when an error on a button is cleared, had no cold review of their own. The tests for them were written first and failed.
