# Review 07: safety-net tests and the silent database

24 December 2026. Two cold Sonnet reviews of the slice that added tests around untested code, tightened the test-database guard and put a time limit on the database. Each finding was checked before it was accepted.

| Finding | Outcome |
|---|---|
| A link that dies both ways mid-transaction leaves the lane locked on the server, for hours by default | Accepted. Every transaction now tells the database to end it after 15 s without a next step |
| After a timeout, the rollback waits a second full timeout | Accepted. The connection is closed instead |
| The hung-app test fails on a slow link | Accepted. Fewer events, more time |
| "That is safe" was too strong for Custom events with no id | Accepted. Spec 13 says what happens |
| Some spellings of the live address got past the guard: options, a dot after the host, escapes, a pooler with no project | Accepted. Refused, with tests |
| No test noticed a dead connection going back to the pool | Accepted |
| An unreadable address printed its password in the error | Accepted. It was there before this slice |
| If the work inside `transaction` swallowed a failed query, the commit would be a rollback and still look like success | **Not changed.** No caller catches inside a transaction, and it was there before this slice. Look again if one ever does |

## Measured

| Probe | Result |
|---|---|
| Database goes silent for 20 s, before | The sender never got an answer. The worker was still stopped 40 s after the network came back |
| The same, after | The sender got 503 after 15 s. The worker carried on by itself |
| Worker memory, idle | About 70 MB |
| 20 events of 4 MB, one store, two apps | 305 MB at the peak |
| 25 events of 4 MB, five stores | 642 MB |
| 75 events of 4 MB, fifteen stores, which fills the shared 300 MB | 1,373 MB. Railway's trial [allows 1 GB](https://docs.railway.com/pricing/free-trial) |

The memory figures come from the real worker process on Linux with apps that take 3 s to answer. Nothing was lost in any run. The limits per store are the next step, in the slice on practice stores.
