# Review 15: what was still missing

26 December 2026. Commit `80f287f`. Two cold Sonnet reviewers. One got only the problem statement and a browser. The other looked for lost events, ways in, and ways to use up the free plans. A third read the changes.

The tester found all six requirements and all four tests met. The other found no way to lose an accepted event, and none into another store.

## Accepted

| Finding | Now |
|---|---|
| With "Needs you" chosen, a search for an event that was accepted said "No event matches". She would think that it never arrived | It says that the filters may hide it, and the button searches all events |
| Closing the practice panel during "100 in 10 seconds" lost the result | The panel is only hidden, and still says it |
| No sample could be sent while an outage was being simulated | Single ones can. A burst and "Start over" still wait |
| An office shares one connection, so ten stores a day were soon used up | 30. The 50 MB for all of them stay. Tries made by the buttons aren't in those, so a store may now cause 1,500 and not 5,000 |
| An idle worker took 3 GB of Supabase's 5 GB a month | About 0.7 GB. After a quiet minute it looks at alerts every 5 seconds. Deliveries are looked for every second as before. Spec 13 |

## Not changed

| Finding | Why |
|---|---|
| Events with an empty body count as about 49 bytes, and take 1 KB or more. Some 450,000 of them from 10 addresses could fill the database | It takes intent, and a migration of the counting. For a longer life: add a fixed cost to each event |
| A 4 MB event can be downloaded any number of times, and 1,250 times is a month of Supabase's traffic | It takes intent. For a longer life: a limit on reads for each store |
| Slow mode with a burst doesn't say that each answer takes 8 seconds | The switch says "Slow (8 seconds)", and the number on the way goes down |
| Events shows no total for a filter | Counting on every refresh costs more than it tells. Now has the numbers that matter |
| In a practice store "We sent a message about this" doesn't say where to read it | The practice panel shows it under "Alerts sent for this store" |

## Our own mistakes, found by the third reviewer

- 30 stores also meant three times as many tries that no size limit counts. Hence the 1,500.
- A panel that is hidden and not gone also kept a secret on show, and the question "Start over?". Closing now ends both.
- A test that would have passed without the thing it tests: its last look was too long ago.
