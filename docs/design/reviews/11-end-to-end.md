# Review 11: end-to-end test against the brief

24 December 2026. Commit `ecbd807`, with slices 8 and 9 applied. **Verdict: the delivery engine is sound. Fix first: one rule that gives up on a healthy app's events, two alerts that mislead, three screen faults. The hand-in documents don't exist yet.**

## How it was checked

Six cold Sonnet reviewers, each with its own copy of the app, database, site and worker: reliability, recovery, security, fit with the brief, design, and test quality. They reported 69 findings, many of them the same ones. The main session then checked them. **Checked** below says how: *run* means reproduced a second time by the main session, *read* means confirmed in the code, *reviewer* means only the reviewer reproduced it.

Everything ran on a test machine with a production build, not on the live site. GitHub `main` is still `3b838c8`, ten commits behind, so if the live site deploys from there it doesn't have these changes.

## The brief, line by line

| Requirement | Result | Evidence |
|---|---|---|
| 1. Nothing goes missing | **Met** for what reaches Backstop | 100 events in 10 s and 1,000 at once: all saved. Postgres crashed in the middle of 200 events: 95 accepted, 95 in the database, 190 of 190 copies delivered, 105 senders told 503. Gap: A8 |
| 2. Short outages heal alone | **Met**, except 402 and similar | 503, 401, timeouts and dropped connections recovered with no clicks, 7 to 17 s after the app did. Gap: A1 |
| 3. Know when something needs her | **Partly** | Alerts for 401, 422 and signatures arrive in seconds. Gaps: A2, A3, A6, A7 |
| 4. See what happened to any event | **Met** | Every try, answer, header and payload |
| 5. Get missed events back, one or hundreds | **Partly** | Held: automatic. Turned down: 100 and 600 in one press, each sent once. Accepted and then lost: one at a time. Gap: A4 |
| 6. Several apps, isolated | **Met** | A healthy app beside 12 hung ones was as fast as alone: 5.2 s against 5.1 s at the median for 100 events. Gap: A5 |
| Try it without a server | **Met** | Practice panel |
| Something we didn't ask for | **Partly** | The follow-up list works. Why it was chosen isn't explained where the brief asks (PRODUCT.md) |
| Laptop, phone, keyboard | **Partly** | Gaps: B1 to B4 |

## Hand-in: missing today

| Item | State |
|---|---|
| `PRODUCT.md`, `ARCHITECTURE.md` | Headings and comments only. Product thinking and system design are 45% of the marks, and these are where the choices are defended |
| `ai/sessions/`, `ai/PROMPTS.md` | Empty folders, headings only. AI skills are 20%. The claude.ai chats have to be saved by hand: `npm run sessions` doesn't collect them |
| Paxel report | Neither the report nor a line saying it wasn't used |
| Video, hours | "Not recorded yet", "to fill in" |
| Push and deploy | Ten local commits aren't on GitHub. Migrations go first (README, "Updating it"). Then repeat the live checks: the README says the old ones were made before these slices |
| Commit authors | All 25 commits on GitHub are by "Claude". That is honest, so don't rewrite it. Expect to be asked about it, and answer it in PROMPTS.md |
| First-hand research | `docs/research/findings.md` still asks you to try Hookdeck and Svix for 20 minutes. The brief asks for your own view of what they get wrong |

## A. Behaviour

| # | Severity | What goes wrong | Smallest fix | Checked |
|---|---|---|---|---|
| A1 | **Major** | **An app answering 402, 421, 423 or 499 is given up on.** 41 copies were safely on hold behind 503. The app answered 402 for 25 s, and all 41 became "needs you". They stayed there after it recovered. [Vercel answers 402](https://vercel.com/docs/errors/deployment_disabled) for a disabled deployment. This is what the hard rule "never give up because an app is down" forbids, but spec 5.1 and `policy.test.ts:11` ask for it | Spec 5.1 first. Then 402 and 421 to `REFUSING`, 423 and 499 to `TRY_LATER` | run |
| A2 | **Major** | **A false all-clear for bad signatures.** 24 hours after the last bad request she is told "Requests to your Stripe address are no longer being turned away", though no good one ever came. A wrong secret and a quiet day look fixed | Say it only if `last_good_at > bad_signature_at`. Otherwise say no request has come at all | run, clock moved |
| A3 | **Major** | **A relapse within the hour is silent.** 401, then "has stopped answering 401", then 401 again: no message. The last thing she heard is false. The page is right | Let an opening through the cooldown if the last thing sent was an all-clear | run |
| A4 | **Major**, known | **Events an app accepted and then lost can't be sent again together.** 200 of them means 200 pages, each with a question. It is half of requirement 5, and one way to get "they paid, but their order never arrived" | Build spec 5.6: one app, a time range, the duplicate warning, the 1,000 cap. If not, defend it in PRODUCT.md | read |
| A5 | **Major**, known | **A new app gets no history.** The brief says a second app comes next month. `backfill` queued 0 for it, because the event already had a copy for the first app | `backfill --since` for one app, with the same warning | run |
| A6 | Medium | **The brief's own 20-minute outage sends no message, during or after.** Deliberate, and reasonable during. But she only learns that customers were served late if she opens the page. And a practice app stops failing after exactly 30 minutes, which is when "overdue" begins, so an assessor can't see that alert | One message when a hold longer than a few minutes ends: how many events, how many customers. Let practice failing last longer than 30 minutes | read |
| A7 | Medium, known | **If the worker dies, nobody is told.** It sends the alerts | `/api/health` that answers 503 when the worker was last seen over 60 s ago, and a free uptime monitor on it | read |
| A8 | Medium | **Our own database outage leaves no trace.** Senders heard 503. Stripe and Shopify retry, GitHub doesn't. Afterwards the page shows nothing about it | Record when the worker couldn't reach the database, and say "senders may have been refused from 09:00 to 09:20. Send GitHub's again from its delivery list" | reviewer |
| A9 | Medium, known | Apps don't get `X-Shopify-Topic`, `X-GitHub-Event` and the like, so existing handlers must be rewritten | Pass on the event headers. They are already stored | read |
| A10 | Minor | `Retry-After: 1.5`, `-5` or `120.5` waits 1 s, not 30: `Date.parse` reads them as old dates | Parse a date only if it looks like one | run |
| A11 | Minor | `Retry-After` as a date uses the worker's clock, against the rule on database time. An hour fast, a 600 s wait became 1 s | Pass the database's time | read |
| A12 | Minor | One message address that hangs delays every other workspace's messages by 10 s | Don't wait for the batch as one | read |
| A13 | Minor | A compressed body reaches the app without `Content-Encoding`, which isn't stored either. Custom senders only | Keep and pass on the header, or answer 415 | run |
| A14 | Minor | Late events can't be listed: there is no "Late" filter, though the row says "Accepted late" | Add the filter, and link the count to it | reviewer |
| A15 | Minor | An app that is gone for good can't be removed, and what waits for it can only be handled one by one | `operator -- remove-app` | reviewer |
| A16 | Minor | Events that were never tried are listed as "Trying again" | Say "Waiting" | reviewer |
| A17 | Minor | `backfill` sends in random order | Use the event's arrival time | reviewer |

## B. Screens

| # | Severity | What goes wrong | Smallest fix | Checked |
|---|---|---|---|---|
| B1 | **Major** | **At 360 px and narrower the header breaks inside words** on every page: "Backst/op", "No/w", "Practi/ce". 360 px is a common Android width | `white-space: nowrap` on the header. The cause is `overflow-wrap: anywhere` on `body` | run at 320 |
| B2 | **Major** | **With the phone offline, the page looks live.** After 30 s there was no banner, so it can go on saying nothing is outstanding. The banner works when requests fail | Show it on the browser's `offline` event: SWR stops asking while offline, so no error ever comes | run |
| B3 | **Major** | **Typing a date jumps to search.** `12/24/2026` in "From" leaves "From" empty and searches for "24/2026" | `Shell.tsx:78`: ignore `/` in every input, not only search | run |
| B4 | **Major** | **App colours compete with state.** The healthy app is a solid pink block and looks like the broken one. Spec 8 says "a small tab or edge, never a full background" | White rows with a coloured edge | run |
| B5 | Medium | A waiting event's page offers only "I've handled this". "Try now" is on Now | Add it, or link to it | seen in a screenshot |
| B6 | Medium | The front page tells Kavya Shah's story, but the practice store opens empty. She came up after 28 samples | Make her the first sample | reviewer |
| B7 | Minor | Keyboard focus is lost after "Send it again" and "Yes, they're handled". `Esc` doesn't close the question | Move focus to the result | reviewer |
| B8 | Minor | "I've handled these" closes its own question if one more event is turned down meanwhile | Keep it open, for the ones she saw | reviewer |
| B9 | Minor | Right-to-left names move the order number. A 300-letter name fills a phone screen | `<bdi>`, and at most 3 lines | reviewer |
| B10 | Minor | "Start over" deletes everything at one press | Ask, as elsewhere | reviewer |

## C. Security

No way was found into another workspace, past a sender's signature, or to an address inside our network. `npm audit` is clean, and no secrets were found in the history or in the browser's files.

| # | Severity | What goes wrong | Smallest fix | Checked |
|---|---|---|---|---|
| C1 | **Major** | **A leaked link can't be revoked, and it gives away the Stripe signing secret.** `/setup` returns the sender's secret for a real workspace. Every alert carries the link, so all of a Slack channel has it. No command changes the link, a sender's address or an app's secret | `operator -- new-link`. Never return a sender's secret for a real workspace: she already has it from Stripe | run |
| C2 | Medium | **One machine can fill the practice space for everyone.** The limit counts each IPv6 address, and one connection has a whole /64. 61 stores filled 297 MB in 6 s, and then every store was refused. So it takes one machine, not the six visitors review 08 accepted | Count the /64. Not tried on the live site, where Vercel sets the address | limit run, filling reviewer |
| C3 | Minor | Any website can use up a visitor's ten stores with a hidden request | Refuse when `Sec-Fetch-Site` is `cross-site` | run |
| C4 | Minor | Secrets and customers are served without `Cache-Control` | `no-store` in `route()` | run |
| C5 | Minor | A NUL in the search or the address answers 500 or 503. For a sender, 503 means "send it again" | Refuse it as unknown | run |
| C6 | Minor | The burst button has no limit: 2,700 events in 32 s from nine stores | One burst a store every 30 s | reviewer |
| C7 | Minor | `backstop-type` isn't covered by our signature, though apps are told to rely on it | Say so in Connect | read |
| C8 | Minor | The whole body is read before the sender's address is checked. 600 MB took 2 GB. Only when self-hosted: Vercel should refuse it first | Check `Content-Length` first | reviewer |

## D. Tests

499 of 499 passed, three times, with none flaky. 92 faults were put in one at a time: **75 were caught, 15 were real gaps, 2 made no difference.** The code is right today. These are the changes nobody would notice, and you will be changing this code live on the call.

| # | Severity | A fault that passes all the tests | Checked |
|---|---|---|---|
| D1 | **Major** | `/setup` returns every workspace's signing secrets. Workspace check removed from the practice switch, or from the route wrapper | first one run |
| D2 | **Major** | A sender's payload served as a web page, so its scripts would run | run |
| D3 | Medium | Workspace links cut to 2 bytes, which can be guessed | run |
| D4 | Medium | The answer isn't saved again after a failed try, which means duplicates | reviewer |
| D5 | Medium | The worker's heartbeat never updates. The limit of 10 a second is 1,000. "Send again" doesn't probe a held app | reviewer |
| D6 | Medium | No test opens a browser, so B1, B2 and B3 couldn't be caught | read |

One table-driven test covers D1: every `/api/w/[ws]/` route, called with another workspace's link.

## Changed or turned down

| Finding | Outcome |
|---|---|
| Captured GitHub and Shopify requests can be sent again under a new id | Not a new finding. Those senders sign only the body, and slice 9's README says so |
| Timings outside `policy.ts` | True, but harmless. Narrow the rule to delivery timings |
| Commit history holds an author called "t" | Wrong. That was the test copy, not the repository |
| One visitor can stop the practice stores: rated Major | Medium. Practice only, and not shown on the live site |
| Submission items rated as code blockers | Kept, but listed apart: they are Naman's to write |

## Suggested order

1. **A1, A2, A3, B1, B2, B3.** Small changes. An assessor on a phone sees B1 at once.
2. **D1, D2.** Before anything else changes.
3. **B4, C1.** Then decide on **A4 and A5**: build them, or defend leaving them out.
4. Push, migrate, deploy, repeat the live checks.
5. The documents, sessions and video. **If time runs short, these come before anything in A to D marked Medium or Minor.**

## Not checked

The live site, real Stripe, Shopify or GitHub accounts, a real phone, Safari, Firefox, a screen reader, a run on GitHub Actions, and Postgres 17. A real 30-minute, 24-hour or 7-day wait: the clock was moved in the database instead.
