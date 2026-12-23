# Review 04: delivery engine, executed

Subject: backstop.md DRAFT 2, sections 5, 12, 13 step 6 and 14.

Method: schema, receive, claim and finish as SQL on local Postgres 16, a virtual clock (`sim_now()` in place of `now()`), a scripted fake app, one-second worker ticks. Throwaway code in `/tmp/engine-sim`. All times are simulated seconds. Invariants were checked after every simulated step. Limits: claim and finish transactions ran one after another except where "two connections" is stated; HTTP, DNS and the hosts were not exercised; message sending and the sentence were not implemented.

"Invariants clean" means none of these was seen: lane held with `next_probe_at` null and nothing in flight, expired lease left in `sending` over 5 s, two unended incidents, unended incident with nothing outstanding on an unheld lane, held lane without incident, delivered row set back, two probes in flight, more than 5 in flight.

## Scenarios (rules as written)

| | Scenario | Observed |
|---|---|---|
| a | 503 for 20 min, 40 events | 40/40 delivered, 0 needs_you, 63 requests. First acceptance 37.2 s after return, last delivery 44.4 s after. Incident caught 40, expected 40, including the successful probe. Invariants clean. With 5 events: 48.2 s and 49.4 s |
| a2 | App dies with requests in flight (one fails, one is accepted 2 s later), down 20 min | The failed good event set to needs_you after 6 requests, while the app was down. Incident ended at 234 s; app returned at 1211 s. It is never delivered (E1) |
| b | 503 for 24 h, 40 events | 40/40 delivered, 0 needs_you, 1,459 requests. First acceptance 7.2 s after return, last 14.4 s. Caught 40/40. Rule 2 at 1,856 s. Invariants clean |
| c | Bad event 500, good every 10 s (3 h) | needs_you at 2,521 s after 6 tries, no hold, 1,080 good delivered, max latency 0.2 s |
| c | Bad event 422, good every 10 s (3 h) | needs_you at 49 s after 3 tries, no hold |
| c | Bad event 500 or 422, no other traffic (12 h) | Lane held the whole time, 711 requests, event never set to needs_you. As designed; `attempts` grows without bound (E11) |
| c | Bad event 500, one good per hour (12 h) | needs_you at 1,952 s, 38 requests, 2 holds, 1,863 s held in total; 12/12 good delivered |
| c | Bad event 422, one good per hour (12 h) | needs_you at 1,844 s, 35 requests, 2 holds |
| d | 401 for 1 h, then fixed, 40 events | 40/40 delivered, 0 needs_you, rule 1 at 45 s, first acceptance 30.2 s after fix, last 37.4 s. Caught 40/40 |
| e | Accepts one, then 503 for 600 s, 5 good events, 6 h | 2 of 5 good events set to needs_you (first at 1,756 s) (E1) |
| e | Same, 1,800 s, 3 events, 12 h | 2 of 3 set to needs_you (first at 442 s) |
| e | Same, 600 s, 40 events / 120 s, 5 events | 0 needs_you. 40: 33 delivered, 7 still waiting at 6 h, 34 holds, one incident. 120 s: all delivered |
| f | 429 with Retry-After 60, lane open, 50 queued | All 50 requests sent inside the first Retry-After and answered 429; 100 requests in total (E3) |
| f | 429 with Retry-After 300 on a probe during a hold | No request during the 300 s; 11/11 delivered at 320 s. Pass |
| f2 | App answers 429 to everything, 2 h | 1,165 requests, no hold, no incident, no card (E6) |
| g | Worker dies mid-send, lane open | Reclaimed and resent 31 s later. Depends on reading "due" as including expired leases (gap 1) |
| g | Worker dies during a probe | Lane held for ever: `next_probe_at` null, one delivery stuck in `sending`. App recovered at 100 s, new event at 500 s, nothing sent after 23 s up to 3,600 s. Only "Try now" freed it (E2) |
| h | Send again on a needs_you delivery during a hold, twice, with a probe in flight | First press 1 row, second 0; one probe in flight; all delivered. The resent older delivery was added to the incident |
| h | One delivery, two quick presses before it is claimed | Both presses report a change; one send |
| h | Press with a current `lastTriedAt` while the delivery is `sending` | Accepted: the row goes from `sending` to `waiting` with its request still in flight (E8) |
| h2 | needs_you delivery from an ended incident, sent again, then a new outage | New incident caught 0 of 1 (E5) |
| i | Two workers, 200 events, 60 s outage | 200 delivered, none accepted twice. After reopening: 4, 6, 8, 10, 12, 14, 16, 18, 20, 20 starts a second, twice the pace (E7) |
| i | Two connections in threads claiming 50 rows, 20 rounds | No row claimed twice, at most 5 in flight |
| i2 | Lease expires, delivery reclaimed, old request accepted late, newer request then fails | Delivery goes delivered, then back to waiting (E4) |
| j | App fails 1 or 3 times exactly on the last delivery of the backlog | All delivered. 1 failure: same hold, 19 s after return. 3 failures: second hold, same incident, 60 s after return. Pass |
| j2 | Hold ends because its last delivery became needs_you while the app is down | Seen in a2: incident marked ended about 1,000 s before the app returned (E9) |
| k | Event arrives while hold start is uncommitted (two connections) | Not stamped at insert; stamped by the end-of-hold stamp. Pass in the case run |
| k | Event arrives while hold end is uncommitted | Stamped with the incident, due at once. Acceptable |
| k2 | Slipped-in event is itself the successful probe | Not reproduced: older never-tried rows were probed first. By reading, if it were the probe it would be marked delivered before the end-of-hold stamp and be missed |
| k3 | Event arrives while the incident's end is uncommitted | Not run |
| l | All accepted after 8 s, 100 queued | 160 s to clear, no hold, no card. After a 100 s outage: 177 s after return, caught 100/100 |

## Findings

| ID | Severity | Where | What happened | Smallest rule change, and whether re-run |
|---|---|---|---|---|
| E1 | Blocker | 5.2, "End a hold" (`first_failed_at` kept) | One acceptance after a delivery's first failure is evidence against it for ever, including through a later outage where probes add the tries. Good events became needs_you (a2: 1 of 2; e: 2 of 5, 2 of 3). Breaks "an outage of any length sets nothing to needs_you" (test 8) and P2 | No tested fix that holds. Tried: count a failure only if the app accepted something since that delivery's previous failure, threshold 3 or 6 of such counts. It fixed a2 (delivered) and e 600x5 and 1800x3 (0 needs_you), but made e 600x40 much worse (27 of 40 good events needs_you against 0 as written) and delayed the one-good-per-hour bad event to 16,251 s (500) and 5,429 s (422). Do not adopt it. Untested candidate: never set needs_you from a failure while the lane is held (probes are not evidence about an event). By reading, a bad 500 event with almost no other traffic would then never be singled out, leaving only the lane card. Needs its own run of a2, c and e |
| E2 | Blocker | 14 Claim: "then clear `next_probe_at`" | A worker crash, deploy kill or failed finish transaction during a probe leaves the lane held with no probe time. Claim requires a passed `next_probe_at`, so nothing is ever sent or reclaimed | At probe claim set `next_probe_at = now() + 30 s` (the lease) instead of null. Re-run: worked; lane reopened 17 s after the app returned, 11/11 delivered. The crashed row stays `sending` until the rotation reaches it (about 60 s here) |
| E3 | Major | 5.2 slow down; 14 Claim and "A turn" | `resume_after` is checked only when choosing apps. A running turn keeps claiming, so the whole queue is sent against a 429 | Claim returns nothing while `resume_after > now()`, checked under the app lock. Re-run: worked; 5 requests (those already in flight) instead of 50 |
| E4 | Major | 14 "Finish" and lease paragraph | A late acceptance marks the row delivered but leaves the newer lease token valid; the newer failure then sets it back to waiting and it is sent again, or can become needs_you | Finish changes delivery and lane only if the token matches and `state = 'sending'`. Re-run: worked; stays delivered |
| E5 | Major | 14 "Start a hold" stamp | Only rows with no incident are stamped. A resent delivery keeps its ended incident, so the new incident and "Who was affected" miss it; an incident can have nothing in it | Also stamp rows whose incident has ended. Re-run: new incident caught 1 of 1, but the row moved out of the first incident (6 became 5), so that report changes. Keeping both needs an incident-to-delivery table; not run |
| E6 | Major | 5.2, 5.4 | An app that only ever answers 429 is retried indefinitely (1,165 requests in 2 h) with no card and no message | Add to 5.4: nothing accepted for 30 minutes while deliveries are waiting raises a card. Not run |
| E7 | Minor | 5.3 pace, 14 | "Starts a second" is counted per worker process; two workers give 20 a second during a deploy. In-flight limit is shared and held | Count starts from `attempts` in the last second under the app lock, or state that the pace is per process. Not run |
| E8 | Minor | 16 send-again, 5.5 | A send-again on a `sending` delivery is accepted and resets it under a live request. No duplicate observed with one worker (the turn is busy); a second worker could claim it | Ignore send-again when `state = 'sending'`. Re-run: worked; press reports 0 |
| E9 | Major | 14 "Held with nothing waiting or sending", 4 sentence | The hold and incident end as if recovered while the app is still down; `reopened_at` is set and the "recovered" line and message would be shown | End the incident as "recovered" only if a delivery was accepted since it started; otherwise close it without the recovery line and message. Not run |
| E10 | Major | 12 schema vs 5.4 rule 2 | "Held for 30 minutes in total since the incident began" cannot be computed: no column records when a hold started or how long earlier holds lasted | Add `apps.held_since` and `incidents.held_seconds`. Used in all runs; rule fired at 1,804 to 1,856 s |
| E11 | Minor | 5.3, 13 workspace limits | A single permanently bad event with no traffic is probed every 60 s for ever (711 requests in 12 h); `attempts` rows with 2 KB responses are not counted in the 100 MB limit | Back the probe off to 30 minutes after some hours, or keep only the last N probe attempts per delivery. Not run |

## Where the document is silent (reading used)

1. Whether "apps with a due delivery" includes `sending` rows with an expired lease. Used: yes. If not, a crashed send on an idle lane is never reclaimed.
2. Whether a late acceptance also updates the lane (failures, end hold). Used: no, delivery only.
3. Whether finish clears `lease_token`. Used: no.
4. When `probe_count` increments. Used: at probe claim; next probe 15 s if 0, 30 s if 1, else 60 s.
5. Whether a non-probe request still in flight at hold start moves `next_probe_at` when it fails. Used: yes.
6. Whether probe waits get the 20% jitter. Used: no.
7. Whether send-again changes `last_tried_at` or checks state. Used: neither.
8. Where held time for rule 2 is stored (E10).
9. Value of `reopened_at` for a lane never held. Used: full rate of 10 a second.
10. Whether a probe claim also respects the 5 in flight limit. Used: yes.
11. A turn that is "still running" is skipped, and a turn claims again only when a slot frees. Read literally, an event arriving while one slow request is in flight waits for it although 4 slots are free. Used: literal. Not measured.
12. Whether the 1 s "starts" window is sliding or fixed. Used: sliding.
13. Whether 429 during a hold counts toward the incident's `last_result`. Used: no.
14. Whether 429 ever leads to needs_you or a card (E6).
