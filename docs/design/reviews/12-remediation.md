# Review 12: fixing what review 11 found

24 December 2026. One slice at a time, each with one cold Sonnet review of its diff. Findings were reproduced before they were accepted.

## Slice 1: A1, A2, A3, B1, B2, B3

| Finding | Outcome |
|---|---|
| A waiting all-clear went out after she dismissed the events of an app that was refusing again | Accepted. The app's latest answer must now be a yes or a no to an event |
| The same when the app refused once, which raises no alert | Accepted. Same rule |
| An all-clear that failed once and then had to wait counted the wait as tries, and was lost | Accepted. Waiting restarts its hour |
| No test noticed one sender's alert holding back another's | Accepted. A test for it, and one for an all-clear while requests are being turned away again |
| Two workers and a slow message address can deliver messages in the wrong order | **Not changed.** It was there before. It needs two workers, as during a deploy, and a relapse in those seconds |
| No test notices if the page never listens for "offline", or if the `/` handler isn't connected | **Not changed yet.** It needs a browser. Checked by hand in Chromium, and D6 in review 11 covers it |
| Events already turned down with 402, 421, 423 or 499 stay so after the update | **Not changed.** "Send these again" is there for them |

**A rule review 11 didn't ask for.** Letting every relapse through would have sent an app that goes back and forth two messages a time, all day. So all-clears are limited to one an hour. The cost: after a relapse she may hear up to an hour late that it is well.

## Slice 2: D1 to D5 (tests only)

Each new test was checked by putting the fault back: 29 faults, 29 caught. 16 were ours. 13 came from the reviewer, whose first round got 24 past the tests.

| Finding | Outcome |
|---|---|
| Apps' secrets, inbox messages and counts of other stores could leak unnoticed | Accepted. A stranger's answers must now be the same before and after the other store exists |
| Only one made-up link was tried, so a link that matches by its first letters passed | Accepted. Also a prefix, one letter more, wildcards and an empty link |
| The "saved on the next try" test could pass without a failed save | Accepted. It waits for the failure first |
| The heartbeat was only checked on an idle worker | Accepted. Now with an app and a message address that both hang |
| One limit shared by all apps passed | Accepted. Two apps at once |
| Links from `Math.random`, and a payload drawn as HTML on the event page, passed | Accepted |
| The way the test loaded routes may not work on Windows | Accepted. Ordinary imports |
| Giving up on saving after 2 tries, not 3 | **Not tested.** Either is fine |
| `room comes back` in `worker.test.ts` fails on a very busy computer | **Not changed.** It is older, and passes otherwise |

## Slice 3: B4, C1

| Finding | Outcome |
|---|---|
| The event page showed the sender's signature. With the body, Shopify and GitHub events could be posted again as new ones | Accepted. It says "Hidden" |
| `new-link` said nothing about what the old link had already given away | Accepted. The command and the README say it: events, the apps' secrets, the receiving addresses |
| With two buttons, an app's row was a few letters wide on a phone | Accepted. It was there before, and the new edge made it worse |
| "Each of them shows you its own": GitHub doesn't show a secret again | Accepted. Reworded |
| Unclear advice about the alert channel, and three smaller ones | Accepted |
| Changing the Custom address, an app's own secret, or a sender's address | **Not built.** There is no command for these. The README says so |
| Without colours (Windows high contrast) the edges disappear | **Not changed.** Every app has its name beside it |

The picture on the front page keeps its full sheets: nothing there has a state.

## Slice 4: C2, C3, C4, C5, C7, A10, A11, A13, A16

**C7 differs from what was asked.** Apps can't always read the type from the signed body: Shopify and GitHub send it only in a header. Connect and the README say which is which.

| Finding | Outcome |
|---|---|
| A date in `Retry-After` was missed by as long as the answer waited for the lane | Accepted. Both sides now use the same moment |
| `Mon -5` and the like were still read as old dates | Accepted. Only a full HTTP date is one |
| "Every number lives in `policy.ts`" wasn't true | Accepted. Narrowed to deliveries and holds, here and in CLAUDE.md |
| Three faults the tests missed | Accepted. A test for each |
| An address with a port counts as a new visitor each time | **Not changed.** Vercel sends none |
| `OPTIONS` and 405 answers have no `Cache-Control` | **Not changed.** They hold nothing |

## Slice 5: A6, A7, A12, A14, B5 to B10, C6, C8

**A6 sends more than was asked for in one case.** After an outage of over 30 minutes she gets two messages: that nothing is overdue any more, and what the outage touched. Joining them would have tied two sets of rules together.

**A practice app fails for up to 45 minutes, not 30.** "Overdue" begins at 30, and nobody could have seen it.

Found while building, before the review:

| Finding | Outcome |
|---|---|
| The focus came back or was lost by chance, because the page may not have been drawn yet | Fixed. It follows the drawing now, not a guess at its time |
| "You can again in 21 seconds" stayed on the panel and hid that the next press worked. It could happen before, but a limit on one button made it common | Fixed. Only the latest press shows an error |
| An event turned down before a hold and sent again after it counted as one that waited | Fixed, with a test |

From the reviewer:

| Finding | Outcome |
|---|---|
| After "Try now" the focus was still lost, because that button stays until the worker has sent | Accepted. It looks for up to 15 seconds, and stops if she goes elsewhere |
| One event that keeps failing silenced the message about the whole outage | Accepted. Only a refusal holds it back now |
| With 50,000 deliveries, waiting for the hour to pass cost 90 ms of counting every second | Accepted. It is checked before the counting |
| If choosing these messages failed, other alerts taken in the same second were lost for a minute, again and again | Accepted |
| "100 in 10 seconds" as the first press didn't begin with Kavya Shah | Accepted |
| A condition without a test, and one that did nothing | Accepted. One has a test, one is gone |
| A page left open during the update has to be reloaded before "I've handled these" works | **Not changed.** It says "Refresh", and nothing wrong happens |
| Nothing on the page says that a message about a hold couldn't be sent | **Not changed.** The page shows everything that was in it. The spec says so |

## Slice 6: A8, A9, A15, A17, D6

**A8 differs a little from what was asked.** It doesn't tell anyone to resend Shopify's events by hand, but says that Shopify gives up after about 4 hours. The note is about what the worker saw. The site may have fared better.

**A9 is narrower than "pass on the event headers".** Four headers, and each only from the sender it belongs to. A Custom address needs no signature, so it could otherwise pose as Shopify, under our signature.

**A15 keeps the app's row** and marks it as removed. Deleting it would have deleted its tries too, and events left with no app at all would have looked as if they arrived before there was one, for `backfill` to send again.

**D6: the checks were run, but are not in the repo.** Neither Playwright nor another browser driver is among the dependencies, and adding one needs a decision. It would take `@playwright/test` as a dev dependency, `npx playwright install chromium` (about 150 MB), and a job that starts the site and a worker. Run by hand with Chromium: the header at 320 to 1280 px and with text at 200%, the offline line, dates typed in both orders, and 28 steps through the questions, the focus and the new buttons.

| Finding | Outcome |
|---|---|
| After an app was removed, Now said "Everything has arrived" and "all accepted" about events it never got | Accepted. The worst one: the page exists to not say that |
| Such an event read "Handled by you". Nobody handled it | Accepted. "Never accepted" |
| "Shopify tries again by itself", however long the outage | Accepted. For about 4 hours |
| The tests for the gap note passed with the note switched off in the worker's loop | Accepted. One now goes through the loop |
| A try that a dead worker had left open stayed open, and a late yes from a removed app was dropped | Accepted. Both |
| Connect hiding a removed app, and a store opened in the middle of a gap, had no test | Accepted |
| The spec contradicted itself about headers, and about the follow-up list | Accepted. Late customers of a removed app stay on the list: it happened to them |
| The old version doesn't know that an app can be removed | **Not changed.** The README says to use `remove-app` once both parts are updated |
| Now shows only the latest three gaps | **Not changed.** |

Twelve faults put into the finished code: twelve caught. The version that was live before slices 5 and 6 passes all its 634 tests on a database with both new migrations.

## Where each finding of review 11 stands

| State | Findings |
|---|---|
| Fixed | A1, A2, A3, A6 to A17, B1 to B10, C1 to C8, D1 to D5 |
| Left out on purpose, for PRODUCT.md to defend | A4 (send accepted events again together), A5 (old events for a new app) |
| Checked by hand, not automated | D6 |
