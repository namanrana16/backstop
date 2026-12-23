# What we did with the reviews

Reviews 01 to 03 read draft 1 of the spec cold on 23 December 2026. They reported 87 findings, 12 of them blockers, with a lot of overlap. Draft 2 answers them mostly by removing the parts that broke, not by adding rules.

## The changes that answered most of them

| Change in draft 2 | Findings it answers |
|---|---|
| **Blame the app until there is evidence against the event.** One counter replaces four answer classes with separate counters and budgets | R2, R4, R10, R11, F7, F8, F10, F12, F13, F14 |
| **"Recovering" is no longer a stored state.** A lane is held or not. Pace is worked out from the time the hold ended | R5, R8, R17, F6, F9, F21 |
| **One delivery per event and app, ever.** Sending again reuses it, so resend rows and request keys are gone | R18, R19, F20, F25 |
| **An incident ends when everything it caught is delivered or needs her**, and catches events as they arrive | R6, F15 |
| **Every result is one transaction under the app's row lock** | R12, F20, F21, F22 |
| **3 failures start a hold, not 5.** Probes at most 60 s apart, a countdown, and "Try now" | Z2, Z3 |
| **The calm sentence requires zero undelivered events**, and there is one for "on their way" | R14, F16, Z2 |
| **A turn refills slots as requests finish** | R7, F17, Z4 |
| **Supabase instead of Neon** | F1, Z1 |
| **Practice workspaces sleep, and practice modes switch themselves back** | F3, R20 |
| **A build order with a cut line, 13 hours instead of 26** | R1, Z16 |
| **Text from outside is cleaned; responses are stored as bytes** | F4, F5 |
| **Literal IP addresses are checked before connecting** | F18 |
| **Refused requests are counted, not stored** | R29, R36, F19, F26 |
| **`statement_timeout` instead of a timer** | R24, F27 |
| **Outgoing messages instead of browser notices** | R16, Z8 |
| **"Customers notice when this is down", per app** | Z10 |
| **The carbon-copy docket look.** Draft 1 was cream paper and thin rules, which has become a common AI default | Z12, Z18 |
| **The 24-hour strip is gone.** A 20 s demo hold would have been a fraction of a pixel | R34, Z13 |

## Removed from scope

Pausing apps (F23), keeping refused requests, browser notices, CSV export, per-second limits (R23, Z15), automatic deletion of old events (F2, Z6; a workspace has a size limit instead), single-letter shortcuts, choosing event types per app.

## Not adopted

| Finding | Suggestion | Why not |
|---|---|---|
| Z16 | Drop Railway and run the worker and database on one host | The brief stresses that the web app and worker can be separate, and keeping them apart is what lets events be saved while the worker is off |
| Z5 | Add new sources from the page | Every workspace already has a Custom source, and Setup can add an app. Adding sources is listed as not built. The table allows it |
| Z9, R15 | Dismiss or set aside a card | Left out for time. A card clears when its events are sent again and accepted |
| F28 | Answer 409 when a Custom key is reused with a different body | The sender chose the key. Treating the same key as the same event is what the key is for |
| Z11 | Choose a different extra, or argue harder | Kept, with a better argument in section 6 and three rejected ideas |


## Review 04: the engine, run for real

A fourth reviewer built draft 2's rules as SQL on Postgres 16 with a fake clock and a scripted app. It found two blockers that three careful readings had missed. Draft 3 answers them.

| Finding | Answer in draft 3 |
|---|---|
| E1 One acceptance counted as evidence against an event for ever, so good events were given up on in a later outage | Strikes: a failure counts only if the app accepted something since the event's previous failure |
| E2 A worker dying during a probe left the lane held for ever | `next_probe_at` is set to the lease length, never null. Has its own test |
| E3 A 429 didn't stop a queue already being sent | Checked inside the claim. 5 requests instead of 50 |
| E4 A late acceptance could be undone by a newer failure | Finish requires `sending` and our token |
| E5 A delivery sent again was missed by a later incident | `incident_deliveries` table, so it can belong to both |
| E6 An app answering only 429 never raised a card | Rule 2 in 5.4 is now about accepting nothing, whatever the reason |
| E7 Two workers double the pace during a deploy | Accepted and written down |
| E8 Send again could reset a delivery in mid-send | Left alone while sending |
| E9 "Recovered" could be shown when nothing had recovered | The sentence needs an acceptance since the incident began |
| E10 "30 minutes in total" needed columns that didn't exist | The rule was reworded so it needs none |
| E11 A lone bad event is probed every 60 s for ever | Accepted. Practice workspaces sleep; a real one stays visible as a card |

### Where we overruled the reviewer

The reviewer tried the strikes rule and advised against it: when an app crash-loops with 40 events waiting, it gave up on 27 good ones where draft 2 gave up on none. Claude ran both rules again with the case a small shop is more likely to have.

| Case | Draft 2's rule | Strikes, one counter |
|---|---|---|
| App dies with requests in flight, 20 minutes, quiet shop | Good event given up on | Delivered |
| Crash loop, 5 events waiting, 6 h | 2 of 5 given up on | 0 of 5 |
| Crash loop of 10 minutes, 40 events waiting, 6 h | 0 of 40 | 27 of 40, the first after 44 minutes |
| Crash loop of 2 minutes, 40 events waiting, 3 h | 0 of 40 | 19 of 40, the first after 12 minutes |
| One event always answers 500, a good one every 5 minutes | Singled out after 8 minutes | After 51 minutes |
| 20-minute and 24-hour outages | Nothing given up on | Nothing given up on |

We chose strikes. Ordinary outages must never give up on a good event, and draft 2 broke that. The crash loop with a big backlog is rarer, Riya is already being called when it happens, and "Send again" recovers it in one press. **Naman: this is a judgement call. If you disagree, change 5.2 and record it.**

Also measured: an app that refuses one event in three (such as every GitHub push) was held 81 times in 4 hours, and good events waited up to 60 s. Choosing event types per app would fix it. It's listed as left out in section 3, and messages are limited to one an hour per app.

Not simulated: the `incident_deliveries` table, rule 2 as reworded, the sentence, messages, and real network calls. The simulation is kept in [../simulation](../simulation/) as evidence only.

## Last check of draft 3

A fifth reviewer read draft 3 cold for contradictions and found 13, one of them a blocker: the claim rule for a held lane didn't say which rows it may pick, so it could have sent a delivered event again. All were fixed in the text. A sixth compared the whole folder with the brief.
