# Review 06 — Backstop functional QA against the take-home

**December 23, 2026 · Verdict: fix before submission.** The core delivery design worked in local testing. The most important remaining problems are false recovery notices, unsafe repeated resends, and a dashboard that can silently stop refreshing. Keep the PostgreSQL queue and independent app workers.

[Requirements](../../REQUIREMENTS.md) · [Current spec](../backstop.md) · [Current plan](../../PLAN.md) · [Screenshots](06-evidence/)

## How this was checked

Three independent Goldfish reviewers examined delivery correctness, product behavior, and first-time use. The first-time reviewer got the URL and a goal, with no source or instructions. The main review checked claims against code, real HTTP requests, browser behavior and database state. All fixtures were made up.

- The application, worker, migrations, scripts and tests matched the bundled main revision `0ebf0eb`. The bundle contains 19 commits. The working folder has no initialized Git repository.
- Isolated Windows copy with Node 24.11, locked dependencies, Next.js 16.5.3 and PostgreSQL 19, separate app and test databases. Both migrations, TypeScript and the production build passed. Local browser and HTTP scenarios used the Next development server with the actual Node worker. The local execution policy blocked the production-server launch commands.
- All **263 application tests** across 11 files passed. **24 of 25 session-script tests** passed on the unmodified copy. Two proposed changes were tested in the disposable copy only. No application changes were applied to the project.
- Chromium checks at 375, 768 and 1440 px across home, rejected payment, outage, events and detail found no page-width overflow or axe violations under the selected WCAG A/AA rules. The fresh reviewer also used 1280 px and keyboard controls. The phone layout matches the earlier [design snapshot](../../screens/phone-turned-down.png) visually. No pixel-matched baseline, physical-phone or screen-reader test, or production performance measurement was completed.

## Assignment results

| Requirement | Evidence | Result |
|---|---|---|
| P1 / T1 — record accepted events | Warm run of 100 independent POSTs finished in 8.962 s. Direct SQL found 100 distinct events and 200 deliveries. Four simultaneous 100-request batches each recorded 100/100 and 200 deliveries. The built-in burst also saved 100/100. | Pass locally with two apps |
| P1 — duplicates and crashes | Eight concurrent requests with the same sender key returned one ID and seven repeat flags. Stopped the worker during an eight-second send, then submitted four further events. All were saved. After restart, all ten copies were accepted. The interrupted attempt became unknown and a retry succeeded 30 seconds after the first start. | Pass locally. [Paused](06-evidence/worker-stopped.png) · [Recovered timeline](06-evidence/restart.png) |
| P2 / T2 — recover automatically | Two 20-second outages each delivered all eight events without a click. Combined-load runs finished in 35.3 s and 33.2 s from the start. A separate 101-event backlog cleared in 20.3 s after restoring Orders. Time-controlled tests cover 20-minute 503 and 404 outages. | Pass locally. [Outage](06-evidence/outage-1440.png) |
| P3 — ask for help | 401 and 422 both produced alerts and practice inbox messages. 401 recovered after restoring Working. A failed retry can produce a misleading resolution. | Partial |
| P4 — inspect any event | Search, customer links, headers, copies, response excerpts, raw-body copy and large payload worked. History is limited to 100 attempts. The formatted viewer changed a large numeric ID. | Partial |
| P5 — recover one or hundreds | Orders rejected 100. After switching to Working, one resend and then 99 succeeded. Orders recorded 200 total attempts, Analytics exactly 100. Immediate repeated clicks affected zero more rows. A delayed second submission can resend a new rejection. | Pass for normal use, unsafe edge cases |
| P6 / T3 — isolate apps | With Orders held and 100 queued, Analytics accepted the next event in 0.566 s. With Orders slow, Analytics took 0.555 s and Orders 8.561 s. | Pass locally |
| P7 — try without a server | Payment, checkout, order, push, 40 KB push, temporary failure, refusal, rejection, slow mode, burst, outage and reset all exercised. Another workspace's event returned 404. | Pass locally |
| P8 / P9 — customer follow-up | Four customers appeared for eight delayed events. Copy outstanding worked. A failed extra resend incorrectly returned a previously accepted payment to the list. | Partial |
| T4 — first-time use and craft | Fresh reviewer completed outage and manual recovery on desktop and mobile layouts. Search shortcut, no results, paging from 50 to 100 with 501 events, and long payload wrapping worked. Rapid keyboard changes sometimes left the wrong receiver mode selected. | Usable. [Mobile events](06-evidence/events-375.png) |

**Timing caveat.** In the cold development run, parallel scenarios included multiple bursts, route compilation and receiver failures. The 100 scheduled requests all persisted, but the last response came at 11.13 s. The first slow-app scenario took 3.105 s from the start of the sample request until the test observed Analytics completion. The isolated timings above use database timestamps. Repeat T1–T3 on the deployed URL before claiming hosted performance.

## Fix first

### 1. Do not send an all-clear when a retry is merely queued — P3, P5

Set Orders to 422, send a payment, wait for the opening alert, and press **Send it again** without changing the receiver. Both reviewers observed the inbox announcing “Nothing that Orders app turned down is left.” Orders was still rejecting the event. The new alert said it was sending even though the hourly cooldown suppressed it.

[Alert sweep](../../../lib/engine/alerts.ts#L22) closes the alert as soon as no row is `needs_you`. Requeue temporarily moves the row into `waiting`. The [message scheduler](../../../lib/engine/messages.ts#L31) then suppresses the replacement notification. [Now](../../../lib/now.ts#L135) cannot distinguish cooldown from active sending.

**Fix** Keep each unresolved rejection associated with its delivery through waiting and sending. Clear it on acceptance. Resolve the app alert only after its last unresolved delivery clears. Show retry in progress, suppressed and stopped states from the same scheduling rules. Verify 422 → 422 produces no resolution, then 422 → 200 produces exactly one resolution, including a slow retry. Avoid a transient action for zero events.

### 2. Preserve prior acceptance and scope repeated bulk actions — P5, P8

After a 200, explicitly resend to an app now returning 422. The [timeline](06-evidence/duplicate-detail.png) contains the earlier 200, but [Now](06-evidence/replay-375.png) says the customer is still waiting and offers an unguarded resend. Submitting a stale bulk request after another 422 queued it again. The resulting timeline was 200 → 422 → 422 → 422.

[Requeue](../../../lib/engine/lane.ts#L149) targets every current rejection. [Follow-up](../../../lib/followup.ts#L15) uses current state alone. The [detail page](../../../app/w/%5Bws%5D/events/%5Bid%5D/page.tsx#L100) only warns while the current state is accepted.

**Fix** Preserve the first acceptance. Label a failed optional resend separately, exclude previously accepted copies from normal recovery and customer follow-up, and warn whenever `accepted_at` is present. Bind bulk requests to the displayed rejection IDs and attempt versions or an equivalent server-side snapshot. Check under the app lock. A stale request must leave newer failures alone.

### 3. Restore polling after transient API errors — P3, P4, T4

Intercept only the second Now request with HTTP 503. After 9.5 seconds the browser had still made just two requests, despite [“Trying again”](06-evidence/offline.png). The installed SWR implementation skips interval refresh while an error is cached. [Shared polling](../../../components/live.ts#L32) and [Events](../../../app/w/%5Bws%5D/events/page.tsx#L57) disable error retries.

**Tested fix in the temporary copy** Enable retry for network errors and 5xx with `errorRetryInterval: 1500`. In the same Now test the request count rose to five and the stale banner disappeared without user action. TypeScript passed. Apply the policy to Events too, handle rate limits separately, and avoid retrying permanent 404s.

### 4. Keep app identity correct in old rows — P4, P6

Create a store with Orders only, receive a 422, add Analytics, then send another event. The old row places the Orders rejection under Analytics. The [screenshot](06-evidence/column.png) shows the mismatch. The detail query confirmed the old event has only an Orders delivery.

[Headers](../../../app/w/%5Bws%5D/events/page.tsx#L102) iterate today's apps. [Rows](../../../app/w/%5Bws%5D/events/page.tsx#L193) iterate historical deliveries. Render one cell per header keyed by app ID, with “Not connected then” for an absent delivery. Cover adding a second and third app in the browser test.

## Other reproduced issues

| Impact and evidence | Smallest useful change |
|---|---|
| **Unrouted events.** A configured source with zero apps returned 200. After adding an app, the page simultaneously called the event accepted and said it went nowhere. No delivery exists to retry. [Ingestion](../../../lib/engine/receive.ts#L130) · [Summary](../../../lib/sentence.ts#L166) | Show saved-but-unrouted work ahead of every all-clear. Offer an explicit action to create missing copies for a selected app, using the existing uniqueness constraint. Put app setup before publishing a sender address. |
| **Stale worker completion.** Expire lease A, let B return 422, queue a manual resend, then finish A with 200. The next claim returned zero deliveries even though the action reported one. [Completion](../../../lib/engine/lane.ts#L102) | Give each explicit resend a generation. A late success can settle a retry within its own generation. Older generations may only update history. |
| **Concurrent 429s.** Two requests returned waits of 600 s and then 1 s. Only 1 s remained on the app. [Rate limit](../../../lib/engine/lane.ts#L303) | Preserve the latest active deadline with `greatest`. Keep the next probe consistent and prevent an ordinary retry button from bypassing it. |
| **Misleading rejection cause.** Reject A with 422 and B with 400. Successfully retry B. The one remaining event was described as 400 alongside A's 422 response. [Alert data](../../../lib/now.ts#L92) | Select code and response from the same outstanding attempt. For mixed causes show a breakdown or clearly identified example. |
| **Misleading time window.** Two separate eight-event outages produced [“16 events arrived late”](06-evidence/recovered-375.png) next to only the last outage's duration. [Count](../../../lib/now.ts#L64) · [Message](../../../lib/sentence.ts#L151) | Label the count “in the last 24 hours.” Describe the measured hold as time on hold, since it can start after failure and end after actual recovery. No incident tables needed. |
| **Payload fidelity.** A JSON number `9007199254740993` displayed as `9007199254740992`. Copy original preserved the bytes in this text fixture. [Formatter](../../../app/w/%5Bws%5D/events/%5Bid%5D/page.tsx#L225) | Default to raw text or offer a raw view. Avoid parsing numeric identifiers through JavaScript Number for a faithful inspection view. |
| **Quota race.** Seed a 4,999-event counter and send eight distinct requests concurrently. Five succeeded, leaving 5,004. The byte check also omits the new body's size. [Quota read](../../../lib/engine/receive.ts#L67) · [Write](../../../lib/engine/receive.ts#L137) | Reserve capacity for new rows with a conditional update inside the save transaction. Roll back and return 429 if it fails. Preserve repeat acknowledgements and include global storage headroom. |
| **Session-export test.** The [Windows fixture](../../../scripts/export-sessions.test.mjs#L194) names this real project. [The scanner](../../../scripts/export-sessions.mjs#L188) checked seven existing AI files plus two fixtures instead of just two. It reported zero secrets. | Point the check at a temporary fixture root and its exported sessions. This isolated change passed all 25 tests in the disposable copy. Keep the production scanner's project-wide coverage. |

## Smaller changes and scope

- [Attempt history](../../../lib/events.ts#L6) fetches only the last 100. The UI offers “Show earlier tries” using the total but cannot load all of them. Add cursor paging for older attempts and test 101. This is a code-review finding.
- During a [worker outage](06-evidence/worker-stopped.png) the main warning was correct but each lane said “Sending now.” Use “Queued until the worker returns” and disable ineffective immediate actions.
- The first-time reviewer saw three fast Down presses move focus to 422 while 503 remained selected. Preserve the final selected mode while a request is pending and verify it against the server. This was a reviewer observation.
- The [operator command](../../../scripts/operator.ts#L75) adds sources and apps. Provide in-place URL and signing-secret updates so a moved app can recover its original backlog. This is a code-review finding.
- Keep the existing docket layout, customer list and simple 503 versus 422 demonstration. Prioritize accurate status and safe recovery over a new queue, more dashboard features or a redesign.

## Release checks still open

1. Deploy and repeat the assignment checks on the public URL, including a real 20-minute outage with the browser closed. [Earlier build notes](../../../ai/notes.md#L53) record a separate local 20-minute run. This review independently verified simulated 20-minute cases and short real HTTP outages.
2. Verify hosted worker restarts, external HTTPS and alert delivery, storage limits, credits and 14-day availability. Local tests used the built-in receivers and inbox. No real third-party messages were sent.
3. Run a physical-phone and first-time human walkthrough. Automated keyboard, responsive and axe checks provide partial coverage.
4. Restore the bundled history before publishing. Finish the README's URL, video and hours, the two personal documents, AI transcripts, prompt reflections and Paxel report or permitted opt-out. Check all links privately. Current placeholders are visible in the reviewed folder.

The review added this report and nine screenshots. Application code and existing tests were left unchanged.
