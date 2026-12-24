# Review 08: page crashes, practice limits, alerts, dismissing, healed outages

24 December 2026. One cold Sonnet review for each of five slices. Each finding was checked before it was accepted. The ones that changed the most, and the ones that were turned down:

| Slice | Finding | Outcome |
|---|---|---|
| Page crashes | A link on the error page does nothing if it leads to the page that broke | Accepted. Plain links, which load the page |
| Page crashes | No test presses "Load it again" | **Not changed.** It was pressed in a real browser. A unit test would test a mock |
| Practice limits | Ten stores a day, each living a week: one visitor can collect 60 and still fill the 300 MB | Accepted. One visitor's stores together hold at most 50 MB |
| Practice limits | Large events waiting for room hold up small ones in the same lane | Spec narrowed to other lanes. A store holds 5 MB, so its lane has one such event at most a few seconds |
| Practice limits | A visitor who keeps sending large events could keep the room for large ones full | **Not changed.** Only other visitors' large practice events wait, never small ones or a real workspace |
| Alerts | After the migration every old message would have looked new and gone out again | Accepted. The migration fills in the old rows. Tested on rows made the old way |
| Alerts | The message still said "is answering 401" after the app moved on to 503 | Accepted |
| Alerts | The headline counted ordinary events as overdue | Accepted |
| Dismissing | Dismissing everything behind a held app announced that the app was back | Accepted. No record is kept of a hold that ended this way |
| Dismissing | The open question could jump to another app that has the same version number | Accepted |
| Dismissing | An app that turned an event down showed the "accepted" mark once she dismissed it | Accepted |
| Healed outages | The headline said "All quiet" for an event that waited 5 minutes and was then accepted at the first try, while the list showed its customer | Accepted. Both now use the same definition of late |
| Healed outages | "Everything has arrived" was said after she dismissed one that never did | Accepted |
| Healed outages | The copied list stopped at 5,000 people and said it had everyone | Accepted. It has everyone |
| Healed outages | With 50,000 events in one store and 20,000 of them late, Now takes about 0.3 s to read | **Not changed.** Fine at this size. A larger store would need a stored summary |

## A rule with one exception

`CLAUDE.md` says lanes never share a limit. Practice lanes now do: together they may be sending at most 64 MB. Without it, visitors could run the worker out of memory: 1,373 MB in the worst case, with 1 GB on the host. With it the same load peaks at 390 MB, and nothing is lost. An operator's workspace is not counted and never waits for this. Spec 13 has the details.

## Before the site and worker are updated

The migrations go first. The version that was live before them (`3b838c8`) ran its own 313 tests on a database with migrations 007 to 009. All passed but 5, and those 5 check how many bytes a store has used, which 007 changes on purpose.
