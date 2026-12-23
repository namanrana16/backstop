# Review 03: product and scope, read as the grader

Inputs: the brief, `backstop.md`, `findings.md`, `REQUIREMENTS.md`. Section numbers refer to `backstop.md`. Nothing was run; times are computed from the design's own numbers.

## Findings

| ID | Severity | Where | Problem | Suggested fix |
|---|---|---|---|---|
| Z1 | Blocker | s10 table, s14; findings "Hosting" | A 1 s poll keeps Neon awake: 0.25 CU x 24 h = 6 CU-h a day, 180 a month, against the stated 100. The design compares the two numbers and draws no conclusion. 100 CU-h lasts 16.7 days; 5 days of build plus the required 14 days live is 19 days (114 CU-h), before counting the test branch. It survives only if a quota reset happens to fall in the window. The live URL can be dead when graded. | Let the worker idle: sleep until the earliest `next_try_at`, wake it from ingest with an HTTP ping, and stop page polling when the tab is hidden. Or put Postgres on an always-on host beside the worker. Verify the quota and reset date on day 1. |
| Z2 | Blocker | s5.2, s5.3, "The sentence" | Failure is invisible when traffic is small, which is how a tester starts. With one event a hold needs 5 tries at 0, 10, 40, 100, 220 s (plus or minus 20%). For about 3.7 minutes there is no hold and no card, and the only matching sentence is "All quiet ... all delivered", which is false. The same applies to a slow app with a queue. There is no sentence or row state for "retrying", "slow", "paused" or "two apps holding". | Add states "retrying" and "catching up" above calm. Calm requires zero undelivered. Show per app "1 waiting, next try in 40 s". Also hold after N seconds without a success, not only after 5 failures. |
| Z3 | Blocker | s5.3, s5.4, s16; T2 | After the app is brought back, nothing visible happens until the next probe: up to 120 s, and nothing says when that is. The obvious action, Resend, does nothing while held ("they wait like anything else"). A tester will conclude recovery is broken. s16 also contradicts itself: more than 50 resends "put the lane into recovering", even if it is held and the app is down. | A "Try now" button on the held app and on the Needs-you card (sends one probe), a visible probe countdown, and make Resend on a held lane trigger a probe and say so. Never force a held lane into recovering. |
| Z4 | Major | s5.4, s14 | Throughput is at most 4 per second per lane, not 10: the loop claims once a second and a lane has 4 in flight. 100 events take 25 s per app, 212 take 53 s (25 s at the stated ramp), 500 take 125 s. The ramp "up to 10 a second" cannot happen. With the slow setting (8 s) 100 events take about 200 to 225 s. | A lane turn that refills a slot as soon as a request ends, governed by the recovery rate. State the expected drain time on screen ("about 25 s left"). |
| Z5 | Major | s12, s17; brief line 14; P6 | "Two more services and a second app" is not handled. There is no route to create a source and none to edit `routes`. `POST /apps` creates an app that receives nothing. The grader will ask to add a third app. | Add app with source checkboxes (writes `routes`). Add source of kind Custom with a name. Or cut "add app" and list it under left out, with the reason. |
| Z6 | Major | s14 step 5 | Retention deletes events older than 14 days with no exception for undelivered or needs-you ones, and deletes whole workspaces "not seen for 21 days" while senders may still be posting to them. This contradicts "nothing goes missing". `last_seen_at` is not said to be updated by ingest. | Never delete undelivered deliveries or their events. Count ingest as activity. State the retention rule in the product. |
| Z7 | Major | s7 | With the practice clock off, "down for 20 minutes" is 20 real minutes (up to 22 with probe delay), and "down" is the same 503 behaviour as "failing". The 30-minute Needs-you rule cannot be observed at all. No control to turn the clock on or off is specified; only "Replay last night" turns it on, and nothing turns it off. | A visible clock switch in the Practice panel, on by default for the down scenario, with the expected time on each button ("about 20 s"). Make "down" close the connection or time out, or remove it. |
| Z8 | Major | P3, s5.5, "Left out" | The only notice is a browser notification, which needs an open tab and permission (and on iOS an installed web app). Riya's case is nobody looking. P3 is met only if she is already on the page. The webhook is "only if there is time". | Make one outbound notice webhook part of scope, with a visible "notices sent" log so a tester can observe it without Slack. Say when permission is asked and what happens if refused. |
| Z9 | Major | s5.5, s5.1 | A rejected (422) delivery stays "Needs you" until resent; there is no "give up" or dismiss. Resending gets 422 again, so the sentence and card stay red until retention removes them. There is also no practice mode that returns 422, so rule 3 cannot be tried. | "Set aside" action with a reason, kept in the timeline. Add a "rejects one kind of event (422)" practice mode, or remove the separate class. |
| Z10 | Major | s6 | "Who was affected" counts customers for any held app. An Analytics outage reports "9 customers, Rs 48,250" though no customer was harmed, which is the false alarm the feature should prevent. Events rejected with 422 create no incident, so those customers never appear. | Mark each app "customers feel it when this is down" (on for Orders). Include needs-you rejected deliveries in the report. |
| Z11 | Major | s6 "Why this" | The extra is weakly defended. "How many customers are affected" is quoted from the brief's own problem statement, so a grader may see it as part of the ask. Only one rejected alternative is given, and PRODUCT.md must list rejected ideas. "No product we reviewed leads with it" rests on desk research with no hands-on use. | Argue: none of the six needs answers this sentence of the problem, and it changes what Riya does next (contact these people). Add two or three rejected ideas with reasons. Try Hookdeck and Svix before claiming the gap. |
| Z12 | Major | s8; D6, D11 | Warm cream paper, dark ink, IBM Plex with Mono, thin rules and "calm logbook" is now a very common AI default. The 24-hour strip reads as a copied status-page uptime bar. It will look chosen only if something is specific to this problem. No wireframe, type scale or spacing scale exists. | Make the customer ledger and the sentence the identity: a ruled ledger where each held customer is a line that gets struck through or stamped with arrival time. Sketch Now at 360 px and 1280 px before building. Change the paper colour or justify it. |
| Z13 | Major | s4, s8 strip | The strip cannot show the demo. A 20 s practice hold is 0.02% of 24 h (under 0.1 px on a phone). Even 20 real minutes is 1.4%, about 5 px at 360 px, far under the 44 px target. | Scale the strip to the data (last hour when recent), give holds a minimum width, or replace it with a list of holds. See cut list. |
| Z14 | Major | s4; D10 | No loading behaviour is specified except "page can't load data": nothing for first load, workspace creation, a Neon cold start, Send-100 progress, resend in progress, or an unknown workspace token. The brief names "care while things load". | A short table: each screen and action by loading, empty, error. |
| Z15 | Major | s13 limit | 50 requests a second returns 429. A tester firing 100 concurrent requests "within 10 seconds" gets about half refused. Recorded-versus-accepted still passes but it looks like failure. | Limit over a 10 s window (500), or burst 200. Return a plain reason and `Retry-After`. |
| Z16 | Major | Effort (C2) | The scope is about twice 10-12 hours (table below). Eight screens, four sender verifiers, three hosts, 11 test groups, documents and video. | Apply the cut list before writing code. |
| Z17 | Minor | s7; T4 | Testing on a phone with the same data needs the long private URL typed or copied; opening the root makes an empty workspace. On a phone the full-sheet Practice panel hides the effect of each switch. | "Open on your phone" QR or share button. After a switch, close the sheet or show the app's state inside it. |
| Z18 | Minor | s8 | Contrast against paper `#F6F3EC`: ink 15.53, quiet 5.07, delivered 4.80, waiting 5.71, needs you 5.90, recovering 5.84; all pass 4.5:1. Rule `#DDD6C8` is 1.30, below 3:1, so it cannot be the only edge of an input, button or hatch. State colours against each other are 1.03 to 1.23, so shape carries the difference, but only three shapes are given for four states (recovering has none). | Darker border for controls and hatching; a fourth shape. |
| Z19 | Minor | findings, "departs" table | "A 20-minute outage is the brief's own example of something that should heal alone" overstates the brief. It gives 20 minutes as the incident and asks to recover from "short outages" without defining short. | "We read the brief's 20-minute outage as a short outage." |
| Z20 | Minor | s1, findings "Existing products" and "Hosting" | s1 states as fact the Shopify subscription deletion (and findings the Stripe disabling) that findings says came partly from third-party guides. Hookdeck's 3-day retention, the Svix, Convoy and QStash rows and Neon's wake time have no source. "Singapore offered by all three" is listed as still to be checked but written as fact. | Open the official pages and link them, or mark each as unverified. |
| Z21 | Minor | s6 money | "Money comes only from Stripe payment events" does not exclude failed or refunded payments. | Count succeeded payments only and test a failed one. |
| Z22 | Minor | REQUIREMENTS.md | Missing: brief lines 13-14 (she must learn which events were missed, how many customers, and get them back; senders fail differently; two more services and a second app next month). No invented requirement found that would mislead; D12 and C11, C19, N1-N3 are restatements or information, not build items. | Add three items for lines 13-14 and trace the last to Z5. |

## The four tests, walked through

### T1: 100 events in 10 seconds
- Laptop and phone: press "Send 100", about 10 s, then "100 sent, 100 saved, 0 missing". Recorded is visible at once.
- Delivery to each app finishes about 25 s after the start of a healthy run (4 per second), so the list shows "waiting" for up to 15 s after the report says done. The calm sentence has no state for this (Z2).
- With the slow setting still on: about 200 to 225 s to drain, nothing on screen explaining why (Z2, Z4).
- Own script with all 100 at once: about half get 429 (Z15).
- Practice clock makes no difference.

### T2: fail, watch, bring back, recover
Switching the app to failing does nothing by itself; the tester must also send. Nothing says so.

| Step | Clock off | Clock on |
|---|---|---|
| 1 event sent, hold declared | about 220 s (176 to 264) | about 5 s (one try per 1 s tick) |
| 100 events sent, hold declared | 1 to 2 s | 1 to 2 s |
| App brought back before any hold, 1 event, at 45 s / at 120 s | 55 s / 100 s more | a few seconds |
| App brought back during hold: wait for probe | 0 to 120 s (probes at 15, 45, 105, 225, 345 s after the hold) | 0 to 2 s |
| Drain of 100 | 25 s | 25 s (recovery pace is not scaled) |
| Typical worst case, bring back to all delivered | about 145 s | about 27 s |
| "Refusing" (401) card, 1 event / 100 events | about 220 s / 1 to 2 s | about 5 s / 1 to 2 s |
| "Down" card | 30 min | about 30 s |
| "Down for 20 minutes" to recovered | 20 to 22 min | about 22 s plus drain |
| Rejected (422) card, if it could be produced | 40 s | about 2 s |

- "Replay last night" (clock on): about 20 s hold, up to 2 s to probe, 10 s drain; about 32 s. This works and is the path to lead with, but it brings the app back itself, so the tester does not do the "bring it back" step.
- Confusion: clock is off by default (Z7); Resend during a hold does nothing (Z3); if the tester only switched the app and sent one event, the screen says all is well (Z2).
- Phone: the Practice sheet covers the sentence that changes (Z17).

### T3: one event, healthy app and failing app
- Healthy delivery: within about 1 s plus request time. Passes the 3 s target.
- Failing app: the event timeline shows the 500 and the next try. The Now page shows no hold, no card, and "All quiet" for about 220 s clock off, about 5 s clock on (Z2). This looks broken.
- Both practice apps receive every source, so isolation is testable. The tester has to open the event to see it.

### T4: no instructions, laptop and phone
- First screen: "No events yet. Send a sample payment." Good only if that line has the send button in it; the design does not say it does.
- Laptop: `r`, `j`, `k` are not discoverable; show a key hint.
- Phone: separate empty workspace unless the URL is carried over (Z17); strip invisible or untappable (Z13); CSV download and "Copy customer list" behaviour on a phone unspecified; browser notice likely unavailable on iOS (Z8).
- Waits longer than about 10 s with no countdown or progress: hold declaration, probe wait, slow drain (Z2, Z3, Z4).

## Hour estimate

As designed, with AI writing most code and a person checking it. These are estimates, not measurements.

| Work | Hours |
|---|---|
| Scaffold, migrations, three hosts, deploy checks | 2.5 |
| Ingest and four verifiers | 1.5 |
| Worker, claiming, lanes, incidents | 3 |
| Tests (11 groups on real Postgres) and load script | 2.5 |
| Practice panel, payloads, burst, last night, clock | 2 |
| Now page, sentence, cards, strip | 2 |
| Events list and event detail | 2 |
| Incident report, affected, CSV | 1.5 |
| Apps and Sources screens, refused requests | 2 |
| Resend (filters, keys, confirmation) | 1 |
| Phone, keyboard, loading and empty states, visual pass | 2.5 |
| README, PRODUCT.md, ARCHITECTURE.md, PROMPTS.md | 2 |
| Video, Paxel, session scrubbing, submission checks | 1.5 |
| Total | 26 (range 22 to 30) |

Not 10-12 hours.

## Cut list, in order (cut from the top)

| Rank | Cut | Saves | Cost in marks |
|---|---|---|---|
| 1 | 24-hour strip; replace with a text line of recent holds per app | 1 | None if the visual identity moves to the ledger (Z12). Some design risk if nothing replaces it |
| 2 | Refused-requests copy and "Accept these now"; keep a counter and card for bad signatures | 1.5 | None for tests; note it as left out |
| 3 | `j`/`k`/`r` shortcuts; keep focus, tab order, Enter, Esc | 0.5 | Small (D10) |
| 4 | Filtered-set resend and search by customer; keep one, and all undelivered for an app | 1 | Small (P5 still met) |
| 5 | Add-app, add-source, secret editing screens; Sources and Apps become one read-only "Setup" panel | 1.5 | Some: brief line 14. Say why, and show in ARCHITECTURE.md that routes are data |
| 6 | GitHub verifier and Custom extras beyond the `curl` line; keep Stripe and Shopify plus Custom | 0.5 | Some: GitHub is named in the problem. Cut late if it is already cheap |
| 7 | CSV export; keep copy list | 0.5 | None |
| 8 | 422 class as separate behaviour (treat as retry then needs you) | 0.5 | Small; removes Z9 partly |
| 9 | Test groups 9 and 11 reduced to one case each; keep 1 to 8 | 0.5 | Small (W5) if kept tests cover loss and lanes |
| 10 | Retention job and per-workspace limits | 0.5 | None if listed as known problems; also removes Z6 |
| 11 | Separate Incident page; show the affected ledger on Now | 1 | Small |
| 12 | Slow, ramped recovery curve; fixed rate | 0.5 | Small; the ramp is a good design point |

Total saved: 9.5 hours, leaving about 16.5. Reaching 12 requires also dropping Railway (run the worker and Postgres on one host, saves about 1) and accepting about 15. Say so in the hours field rather than cutting below this line.

Do not cut: commit-before-200, lanes, hold and probe, "Try now" (Z3), Practice panel, event timeline, the sentence, who was affected, phone layout, tests 1 to 8, the two documents and video. These carry marks directly.
