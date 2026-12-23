# Research report, in full

Produced by Claude's research tool on 23 December 2026 and saved here as it was delivered. It is raw material, not the design.

**Where this report and [the spec](../design/backstop.md) disagree, the spec wins.** The report's hosting choice (Neon), retry rules, data model and look were all changed after review. [findings.md](findings.md) lists what changed and why. Numbers in square brackets point to the sources at the end. Many of those are vendor blogs, so open the official pages before quoting anything.

---

# Build Plan: "The Missing Events", what to build in 5 days and about 11 hours

Build a small, incident-first webhook inbox: one always-on ingest endpoint that saves every Stripe/Shopify/GitHub event before saying "got it", a separate worker that delivers to each of Riya's apps on its own lane with paced, automatic catch-up after an outage, and a home screen that answers in one sentence "what happened, who it touched, is it fixed", plus, as the one unasked-for extra, a **"Who was affected" outage report** that turns missed events into customers, orders and rupees.

## TL;DR

- **What to build:** "Backstop" (working name), an incident-first webhook inbox. Ingest is write-before-ack and dedupes on provider IDs, each destination gets its own delivery lane with a circuit breaker and a paced drain, and replays are bulk-safe. The first screen is a sentence, not a dashboard. The extra is the "Who was affected" report (customers, orders, money per outage), chosen because the brief opens with a customer writing in and the tools on the market answer in deliveries and attempts.
- **Stack:** Next.js on Vercel Hobby (UI + ingest), Neon Postgres Free (queue with `FOR UPDATE SKIP LOCKED` leases), and a ~200-line Node worker on Railway's Free plan. Railway's docs say inactivity is judged by outbound packets, database connections included, so a worker that keeps polling the database stays awake. Fallbacks are Fly.io's new Free plan (needs a card) or $5 paid. Don't use Render free for ingest: Render's FAQ says free instances spin down after 15 minutes with no incoming traffic and take about a minute to spin back up. Don't use QStash or Inngest to do deliveries, because that outsources the core you're being judged on.
- **Plan:** deploy on Day 1 and keep it deployed. Days 1–2 build the engine with tests. Day 3 builds the UI and the Practice Store. Day 4 adds the report and polish. Day 5 is docs, video and Paxel. That's about 11 hours, with cut lines spelled out. Raw sessions and PROMPTS.md notes get recorded from the very first prompt.

---

## 1. Executive recommendation

| Decision | Recommendation | Why (one line) |
|---|---|---|
| Product | Incident-first webhook inbox with paced recovery | Riya's pain is a stressful morning, not a missing feature list |
| Thesis | "Other tools report deliveries. Riya needs to know about her customers." | It ties product thinking, design and system design to one idea |
| First screen | A status sentence + "Needs you" card + affected summary + per-app lanes | It shows the most important thing first, which the brief rewards explicitly |
| The extra | "Who was affected" outage report (customers / orders / ₹ / still-pending), exportable | It answers the customer email directly, can be demoed in 20 seconds, and works on made-up data |
| Stack | Vercel (Next.js) + Neon Postgres + Railway worker | Ingest doesn't depend on the worker, it's free, and Postgres is easy to explain live |
| Not building | Login, teams, billing, transforms DSL, real provider reconciliation APIs, email, ordering guarantees | Each cut is defended in section 3.4 |

---

## 2. Provider behaviour: why Riya's morning happened

### 2.1 Verified comparison (official docs unless noted)

| | **Stripe** | **Shopify** | **GitHub** |
|---|---|---|---|
| Response deadline | Not published exactly ("a few seconds" per Hookdeck's guide) [1] | 1 s to connect, 5 s for the whole request (shopify.dev) [2] | 10 s on GitHub.com (GitHub Enterprise Server 3.20 docs say 30 s) [3][4] |
| Automatic retries | Live mode: exponential backoff for up to 3 days. Test mode: 3 attempts over a few hours [5] | 8 retries over 4 hours, exponential backoff (changelog, 10 Sep 2024). The legacy policy was 19 retries over 48 hours [6][7][8][9] | **None.** "GitHub does not automatically redeliver failed deliveries" [4] |
| What happens to the subscription | Endpoint disabled after continued failure, with an email. If the endpoint is disabled or deleted when a retry is due, that event's retries stop [5][10] | After 8 consecutive failures, subscriptions created via the Admin API are **deleted**. Ones declared in `shopify.app.toml` are kept [11][12] | Nothing is disabled, but the failed delivery is never retried |
| Ordering | Not guaranteed | Not guaranteed (use `X-Shopify-Triggered-At` / `updated_at`) [13] | Not guaranteed |
| Duplicates | Yes, dedupe on `event.id` [1] | Yes. Dedupe on `X-Shopify-Webhook-Id`, **not** `X-Shopify-Event-Id`, which separate deliveries can share [11][2][13] | Redeliveries keep the same `X-GitHub-Delivery` GUID [6] |
| Signature | `Stripe-Signature` header with timestamp + `v1` HMAC-SHA256. Stripe libraries' default replay tolerance is 5 minutes [1] | `X-Shopify-Hmac-Sha256`: base64 HMAC-SHA256 of the raw body using the app's client secret [14]. Return 401 on mismatch [11][2] | `X-Hub-Signature-256`: `sha256=` + hex HMAC of the raw body |
| Manual redelivery | Dashboard resend up to 15 days. `stripe events resend` up to 30 days [15][16] | No documented resend. Re-fetch via the Admin API [11][17] | UI or REST `.../deliveries/{id}/attempts`, past 3 days only [6][18] |
| API recovery | `GET /v1/events` goes back 30 days [10]. `delivery_success=false` returns events that failed for at least one endpoint [19][20] | Shopify says don't rely on webhooks and run reconciliation jobs. Admin API `updated_at` filters return **current state, not a history** [21][6] | Deliveries API lists the last 3 days. After that, reconcile from the REST API [22] |
| Monitoring | Dashboard "Event deliveries" tab (Delivered / Pending / Failed) | Delivery metrics report for Dev Dashboard/CLI apps. Shopify's "Troubleshoot webhooks" page calls a failed-delivery rate over 0.5% higher than average, a sign the webhook may be failing across stores or repeatedly | "Recent deliveries" list, 3 days |

### 2.2 What this means for Riya (inference)

- **The same 20-minute outage plays out three different ways.** Stripe will probably retry into the window and she may recover without knowing. Shopify retries for 4 hours, so a short outage is survivable, but a broken deploy that lasts an afternoon can **delete the subscription**, and then events stop arriving with no errors at all. GitHub doesn't retry, so every push during those 20 minutes is gone unless someone redelivers within 3 days. That's why "searching logs" fails: each provider leaves a different trail, with a different deadline.
- **A gateway changes which party has to be up.** With Backstop in front, the providers only ever talk to an always-on ingest. That matters most for GitHub, where there's no retry at all, so Backstop's ingest uptime *is* her safety net. Say this honestly in PRODUCT.md: events that never reached Backstop can only be recovered from the providers' own APIs (Stripe 30 days, GitHub 3 days, Shopify current state).
- **A replay trap most guides miss:** if a gateway forwards Stripe's original signature and replays 20+ minutes later, Stripe's library will reject it because of the 5-minute timestamp tolerance. Backstop therefore **re-signs every delivery with its own HMAC** and stable headers (`X-Backstop-Event-Id`, `-Attempt`, `-Timestamp`, `-Signature`), and passes the original headers through for reference.
- **Conflict flagged:** some 2026 vendor blogs still quote Shopify's old "19 retries over 48 hours". The Shopify changelog (10 Sep 2024) and current docs say 8 over 4 hours [6][7][23][24]. Use the current figure.

---

## 3. Market scan and point of view

### 3.1 Products

| Product | What it is | Retry / issue / replay UX | Free tier / price (late 2026, as published) | Gap for Riya (opinion) |
|---|---|---|---|---|
| **Hookdeck Event Gateway** | Hosted inbound gateway | Configurable linear/exponential retries (up to 50 automatic). Failures are grouped into "Issues". Bulk retry [25][26]. Rate control | Developer $0: 10,000 events/month, 3-day retention, 1 user. Team from $39/month [27][28][29] | Strongest product here. It still talks in events, attempts and connections, and 3-day free retention is short for a "what happened last week" question |
| **Hookdeck Outpost** | Outbound delivery (OSS + managed) | Exponential/custom retries, portal replay | Managed $10/M events, first 50k free; self-host free [26] | Built for *sending*, not Riya's case |
| **Svix Ingest** | Receiving side of Svix | Stores and retries, replay/recover from logs | Svix's pricing page: Free up to 50k messages/month with 7-day payload retention; Basic from $20/month with 30-day retention; Professional from $490/month with 90-day retention | Developer-centric logs. Hookdeck's platform guide (written by a competitor) names the $490/month step to Professional as the trade-off |
| **Convoy** | OSS (Elastic License 2.0) gateway, in and out | Retries with jitter, per-endpoint rate limits, circuit breaker that probes before resuming [30][31] | Self-host free. One review says circuit breaking and transforms are license-gated in OSS builds (unverified) [32] | A great engine model. Running it is ops work Riya doesn't have time for |
| **Hook0** | Mostly outbound, EU | API replay | Free 100 events/day; €59 Startup [29] | Not built for receiving |
| **webhook.site / ngrok** | Inspection and tunnelling | Shows requests; no durable delivery | Free tiers | Debugging tools, not a safety net |
| **Inngest / Trigger.dev** | Durable functions | Step retries inside code | Inngest free 50k executions/month [33] | Retries *your code*, not deliveries to N apps. Using them for the core is risky under the "build the core yourself" rule |
| **Upstash QStash** | HTTP message queue | Retries + DLQ, dedup IDs | Free 1,000 messages/day, and **each retry counts as a message** [34] | It *is* a webhook deliverer, so using it for delivery outsources the graded core. The quota can also run out under evaluator bursts |
| **Cloudflare Queues** | General queue | Delays, DLQ | On Workers Free since 4 Feb 2026: 10,000 ops/day, 24-hour retention [35] | A good building block (fallback stack) |
| **AWS SQS/EventBridge** | General queues/bus | DIY | Not re-verified in this pass | Too much glue for 11 hours |
| **2026 small entrants** (AnyHook, EventDock, Webhooker, Tell Me When Down…) | Single-URL relays, monitors | AnyHook's free retries stop at 35 minutes [36] | Various | Much of the 2026 search landscape is these vendors' SEO content. Treat their claims about rivals with caution |
| **DIY** (queue + worker, transactional inbox, reconciliation cron) | What Stripe and Shopify themselves recommend | Whatever you build | Free | Correct but invisible. Nobody builds the "what happened last night" screen |

### 3.2 What they get wrong (opinion, partly tested)

These hypotheses were tested against the vendors' own docs and positioning. Direct HN/Reddit user complaints could **not** be gathered in this pass, so treat this as a reasoned view, not survey evidence.

1. **They speak the system's language, not the business's.** "Issue #42: 37 failed events on connection X" vs "9 customers paid and didn't get an order confirmation." Riya's morning starts with a customer email. **Confirmed as a gap:** no product reviewed leads with customers, orders or money.
2. **"Are we OK now?" has no one-line answer.** Dashboards show counts and charts. Riya needs one sentence and one button.
3. **Recovery is a button, not a behaviour.** "Bulk retry with one click" is real (Hookdeck) [25], but the safe default after a server comes back is *paced, oldest-first, stop-if-it-fails-again*, and that should happen automatically. Hookdeck does offer rate control, so the critique is about the default and the UX, not missing capability.
4. **They can only protect what reached them, and they don't say so.** No product shows "events the provider sent that we never saw." This is why the reconciliation ledger is the obvious *next* feature (section 4).
5. **Alerting per failure instead of per incident.** Hookdeck's Issues do group failures [25]; many DIY setups don't. Backstop sends one notification when an incident opens and one when it resolves.
6. **Signature forwarding quietly breaks replays** (the Stripe 5-minute tolerance trap above).

### 3.3 Product concepts scored

Scores are 1–5, weighted by the rubric (Product 25, Design 25, System 20, AI 20, Code 10). Feasibility is a gate, not a weight.

| # | Concept | Product | Design | System | AI* | Code | Weighted | Fits 10–12 h? |
|---|---|---|---|---|---|---|---|---|
| 1 | Conventional gateway dashboard ("Hookdeck-lite") | 2 | 2 | 4 | 3 | 3 | 2.7 | Yes, but generic and reads as slop |
| 2 | Incident-centred ("the morning after" home screen) | 4 | 5 | 4 | 3 | 3 | 3.9 | Yes |
| 3 | Completeness ledger (reconcile against provider APIs) | 4 | 3 | 5 | 3 | 3 | 3.6 | No. Needs mock provider APIs to be believable |
| 4 | Business-object-centred (customers/orders affected) | 5 | 4 | 3 | 3 | 3 | 3.7 | Partly. Payload extractors per source |
| 5 | Smart recovery (breaker, probe, paced drain) | 3 | 3 | 5 | 3 | 4 | 3.5 | Yes |
| **6** | **Amalgam: 2 + 5 as core, 4 as the extra, 3 as "next"** | **5** | **5** | **5** | **4** | **4** | **4.7** | **Yes, if UI scope stays tight** |

*AI score depends on process more than concept. The amalgam scores higher because it gives clearer "I overruled the AI" moments (e.g. the AI's default immediate bulk retry vs a paced drain).

### 3.4 Recommendation: Backstop

- **Thesis:** "Webhook tools tell you about deliveries. Riya needs to know about her customers. Backstop holds every event until her apps take it, heals short outages on its own at a pace her server can handle, and when something breaks it says in one sentence what happened, who it touched, and whether it's fixed."
- **Core journey (the brief's six abilities):** point the providers at Backstop → events are stored before they're acknowledged (1) → her app goes down, Backstop retries, the breaker opens, a probe succeeds, and the backlog drains at a pace with no action from her (2) → if it can't fix itself (401s, 404s, retries exhausted, bad signatures), one "Needs you" card says why and what to do (3) → each event's timeline shows arrival, verification, routing and every attempt with status, time and response snippet (4) → replay one, a filtered set, or "everything from this incident", idempotently and paced (5) → each app is its own lane, so the Analytics app timing out never slows Orders (6).
- **First screen, calm:** "All quiet. 214 events in the last 24 hours, all delivered. Last: Shopify orders/updated, 2 minutes ago." Below it, per-app lanes with a thin 24-hour strip.
- **First screen, incident:** a heading sentence, e.g. "Orders app isn't answering (connection refused since 02:14). 37 events are waiting here, safe. Next try in 40 s. You don't need to do anything yet." Then the "Who's affected so far" summary, then lanes (Analytics shown healthy to make isolation visible).
- **Cut list (defend these in PRODUCT.md):**
  - Login, teams and billing: allowed by the brief. A per-visitor sandbox replaces login.
  - Transform/filter DSL: not Riya's problem.
  - Real provider reconciliation (Stripe Events API, GitHub deliveries API): needs real accounts, and the brief allows only made-up data. Describe it as the next step, and show the "events we never saw" idea as a static explainer, not a fake button.
  - Email alerts: in-app + browser notification + an optional Slack-compatible webhook URL is enough. Add email only if ahead.
  - Ordering guarantees: at-least-once and unordered, documented, with advice to re-fetch current state.
  - Editing payloads before replay: dangerous for payments.
  - WebSockets: 2-second polling is simpler and works well on serverless.

---

## 4. The one thing not asked for

| Candidate | Value to Riya | Differentiation | Feasible with made-up data | 5-minute-demo-able | Verdict |
|---|---|---|---|---|---|
| **"Who was affected" outage report** (customers, orders, ₹, still-pending; CSV export) | 5/5, answers the customer email | 5/5, nobody leads with it | 4/5, per-source field extractors | 5/5 | **Pick** |
| Gap detection vs provider APIs (ledger) | 5/5 | 5/5 | 2/5, needs a fake provider API | 3/5 | Next, in PRODUCT.md |
| Silence detection ("Shopify usually sends every ~6 min; quiet for 45") | 4/5, catches a deleted Shopify subscription | 4/5 | 3/5 | 2/5, needs time to pass | Strong runner-up |
| Paced recovery with canary | 4/5 | 3/5 | 5/5 | 4/5 | Put in core; it serves requirement 2 |
| Receipt-only ack check (app said 200 but didn't process) | 3/5 | 4/5 | 2/5, needs a callback from her app | 2/5 | Reject: needs app changes |
| Ordering/stale-event guard | 3/5 | 2/5 | 3/5 | 2/5 | Reject: advice in docs instead |
| Idempotency helper snippet | 2/5 | 1/5 | 5/5 | 1/5 | Put as a README snippet |
| Apology/customer list draft | 3/5 | 3/5 | 4/5 | 3/5 | Fold into the report as "Copy customer list" |
| Schema change detection | 2/5 | 3/5 | 3/5 | 2/5 | Reject |

**Defence (write in your own words):** the brief's first trigger is a *customer* saying "I paid but nothing arrived", and Riya's second question is "how many customers are affected". Every product reviewed answers "how many events failed". The report extracts `customer email/name`, `amount + currency` and `order id` from Stripe (`payment_intent.succeeded`, `checkout.session.completed`), Shopify (`orders/updated`) and GitHub (repo, commit and deployer; *money: n/a*). It groups by incident window and labels each row **Delivered late / Still waiting / Needs you**. How it was chosen: list candidates, score them against Riya's two literal questions, then drop anything that needs real provider accounts or an app-side change. Honest limit to state: it can only describe events that reached Backstop.

---

## 5. Architecture and hosting

### 5.1 Stack options (late-2026 limits)

| Option | Ingest always-on? | Background / scheduled work | Gotchas | Verdict |
|---|---|---|---|---|
| **(a) Vercel Hobby + Neon + external worker** | Yes (functions, Hobby max duration 300 s) [37] | Legacy cron is **once per day** on Hobby. Schedules (beta) run at most every 15 min [38][39], 5,000 runs per period [40][41]. Vercel Queues is beta and billed separately [42] | Hobby is for personal/non-commercial use. 1M invocations and 4 h active CPU per month [43][37] | **Primary for web + ingest**, with the worker elsewhere |
| **Neon Free** (DB for a/c) | n/a | n/a | 100 CU-hours per project per month, 1 GB storage, scale-to-zero after 5 minutes **cannot be disabled**. Neon's "Connection latency and timeouts" docs say waking an idle compute typically takes a few hundred milliseconds. Over quota → suspended until next month | **Primary DB.** A worker polling every second keeps it awake: about 0.25 CU × 24 h = 6 CU-h/day, so 14 days ≈ 84 CU-h. It fits, but **cap autoscaling at 0.25–0.5 CU** |
| **(b) Cloudflare Workers Free + D1/DO + Queues + Cron** | Yes, at the edge | 5 Cron Triggers per account, 5-field cron (1-minute minimum). DO alarms work on Free but count against 100k req/day and 100k rows written/day. Queues 10k ops/day, 24 h retention [44][45][46][47][35] | **10 ms CPU** per invocation. **50 subrequests per invocation, and D1 calls count** [45]. Less familiar code to explain live | **Fallback / 100x story.** One Durable Object per destination with alarms is the most elegant isolation model |
| **(c) Railway / Fly.io / Render / Koyeb worker** | n/a | Railway Free: $5 usage/month, no card, 3 services. Railway's docs judge inactivity by outbound packets, database connections included, and a service sleeps 5–10 minutes after its last outbound traffic, so a polling worker stays awake. Fly.io Free (from 23 Nov 2026): $1 with no card (machines stopped after 5 min), $5/month with a card, up to 3 machines. Render: no free background workers. Render's FAQ says free web services spin down after 15 minutes with no incoming traffic and take about a minute to spin back up. Free Postgres expires after 30 days. Koyeb: needs a card; sources disagree on whether new users get a free instance | Railway's own pages disagree ($5 on current pages, $1 on older copies) | **Railway Free for the worker.** Fly.io with a card as fallback. **Never Render free for ingest:** Shopify's 5 s timeout vs about a minute to wake |
| **(d) Supabase all-in** (Edge Functions + pgmq + pg_cron) | Yes | pg_cron available. Edge Functions 500k invocations, 150 s wall clock [48] | Free projects pause after 7 days of low activity (pg_cron stops) [49]. Logic split across SQL and functions is harder to walk through live | Viable alternative, but not recommended for the live-change call |
| **(e) QStash / Inngest / Trigger.dev as the runner** | n/a | QStash 1,000 msgs/day with each retry counted; Inngest 50k executions [34][33] | Delegates retries, DLQ and backoff, the very thing being graded | **Avoid for delivery.** Acceptable only as a wake-up timer |
| **Paid fallback (~$5)** | n/a | Railway Hobby $5 includes $5 usage [50]; Cloudflare Workers Paid $5 [51][52] | Indian cards generally work, but check before Day 1 | Use if a free tier misbehaves on Day 1 |

**Recommended:** Vercel (Next.js app router: UI + `/in/:token/:source` ingest + JSON API) → Neon Postgres (pooled connection string for Vercel, direct for the worker) ← Railway worker (`worker/index.ts`, imports the same `lib/` as the web app). **Why:** ingest never depends on the worker; if the worker dies, events still land and the UI shows "Delivery worker paused: events are stored and will be sent when it's back" from a heartbeat row. Postgres gives transactions for write-before-ack + fan-out, `SKIP LOCKED` for leases, and SQL for the affected report, all of which can be explained on a call. **Fallback:** the same worker on Fly.io (card) or Railway Hobby ($5). Avoid changing architecture mid-week.

### 5.2 Event path

```mermaid
flowchart LR
  P[Stripe / Shopify / GitHub<br/>or Practice Store] -->|POST raw body| I[Ingest route on Vercel]
  I -->|1 verify signature<br/>2 dedupe key<br/>3 one transaction:<br/>event + delivery per route| DB[(Neon Postgres)]
  I -->|2xx only after COMMIT<br/>401 bad sig, 503 DB down| P
  W[Worker on Railway<br/>lane per destination] -->|claim due deliveries<br/>FOR UPDATE SKIP LOCKED + lease| DB
  W -->|POST re-signed, timeout 10s| A1[Orders app]
  W -->|POST re-signed, timeout 10s| A2[Analytics app]
  W -->|attempt row, next_attempt_at,<br/>breaker state, incident| DB
  UI[Next.js UI polls every 2s] --> DB
```

### 5.3 Ingest rules

- **Write-before-ack:** read the raw body (cap 1 MB → 413), verify the signature, compute the dedupe key, then `BEGIN; INSERT event ... ON CONFLICT (source_id, dedupe_key) DO NOTHING; INSERT deliveries for each active route; COMMIT;` and only then return 200. A duplicate returns 200 and increments `duplicate_count` ("Stripe sent this twice; we kept one"). If the DB is unreachable, return 503 so Stripe and Shopify retry. GitHub won't, which is why ingest stays on the most available tier.
- **Dedupe keys:** Stripe `event.id`; Shopify `X-Shopify-Webhook-Id`; GitHub `X-GitHub-Delivery` [6]; generic: `webhook-id`/`Idempotency-Key` header, else SHA-256 of the body.
- **Bad signatures:** **reject with 401 *and* quarantine** (store, capped size, rate limited, not fanned out). Reason: 401 is correct against forgers, but if Riya rotates a secret wrongly, every real event fails, and quarantine lets her fix the secret and **release** them (re-verified with the new secret). This becomes a "Needs you" card: "Stripe signatures failing since 03:12, likely a secret mismatch."
- **Store:** raw body bytes, selected headers, `received_at`, `signature_status`, extracted `subject` (customer, order, amount) for the report.

### 5.4 Delivery engine

- **Claim (per destination lane):** `UPDATE deliveries SET status='in_flight', lease_until=now()+'60s', attempts=attempts+1 WHERE id IN (SELECT id FROM deliveries WHERE destination_id=$1 AND status IN ('pending','retrying') AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT $cap FOR UPDATE SKIP LOCKED) RETURNING *`. Rows whose lease has expired (`status='in_flight' AND lease_until<now()`) are also due, which handles crash recovery.
- **Isolation:** one async loop per destination with a concurrency cap (default 4), a 10 s `AbortController` timeout, and its own breaker. A slow app fills only its own lane.
- **Attempt record:** insert an attempt row *before* sending (`started`) and update it after (status, ms, first 2 KB of response, error kind). An attempt left `started` after a crash is shown as "Worker stopped mid-send; result unknown; sent again."
- **Response classes:** 2xx → delivered. 5xx, timeout, connection refused or DNS failure → retry. 429 → honour `Retry-After` and slow the lane, without counting toward the breaker. 408 → retry. 410 → pause the destination and raise "Needs you". Other 4xx → 3 quick retries (deploys briefly 404), then **Needs you**, because a human has to change code or config.
- **Retry schedule (real clock):** 10 s, 30 s, 1 m, 2 m, 5 m, 10 m, 20 m, 30 m (≈68 min total, which covers a 20-minute outage), then 1 h, 2 h, 4 h, 8 h, then every 12 h up to 72 h. Full jitter of ±20%. **Demo clock:** a per-workspace multiplier (e.g. ×60) so "20 minutes" plays out in 20 seconds. The UI always shows which clock is on.
- **Circuit breaker per destination:** opens after 5 consecutive failures, or 50% failure over 20 attempts. While it's open, no per-event retries fire; one **probe** (the oldest waiting event) runs at 15 s, 30 s, 1 m, then every 2 m. When a probe succeeds → half-open → **paced drain**: oldest first, 2/s rising to 10/s, and stop and re-open on a failure. This is the "recovers by itself without a replay flood" story.
- **Needs you:** breaker open for more than 10 minutes (on the demo clock); retries exhausted; non-retryable 4xx; 410; quarantined signatures. **Incident:** opens on the first breaker-open for a destination and closes when the backlog is 0. Notifications are one on open and one on resolve (in-app banner, browser Notification, optional Slack-compatible URL).
- **Bulk replay:** creates a `replay_batch` row (filter + ids). For each (event, destination) it sets an existing non-delivered delivery to pending, or, for already-delivered ones, inserts a redelivery with `UNIQUE(event_id, destination_id, replay_batch_id)`. Double-clicking can't double-send. Replays go through the same paced lane. Confirm with a count: "Send 37 events to Orders app?"
- **Ordering:** none guaranteed (matching the providers). Document "re-fetch the object's current state when order matters."
- **Retention/pruning:** a worker job daily: delete events older than 14 days in demo workspaces, and keep attempts only for retained events. Watch Neon's 1 GB.
- **Security:** destination URLs must be https. Resolve DNS and block private, loopback, link-local and metadata ranges. Don't follow redirects. Cap stored response bodies. Built-in sandbox receivers are allowlisted. Workspace tokens are unguessable. Ingest rate limit is about 50 req/s per workspace with a daily cap.
- **Demo multi-tenancy:** on first visit, create a workspace (cookie) seeded with 3 sources, 2 apps ("Orders app", "Analytics app") pointing at built-in receivers, and a "Reset sandbox" button. No login. Evaluators can't affect each other.

### 5.5 Data model

| Table | Key columns | Indexes / constraints |
|---|---|---|
| `workspaces` | id, token, demo_clock_multiplier, created_at | unique(token) |
| `sources` | id, workspace_id, kind (stripe/shopify/github/generic), secret, ingest_token | unique(ingest_token) |
| `destinations` | id, workspace_id, name, url, max_concurrency, timeout_ms, paused, breaker_state (closed/open/half_open), breaker_opened_at, next_probe_at, consecutive_failures | |
| `routes` | source_id, destination_id, event_type_pattern | unique(source_id, destination_id) |
| `events` | id, workspace_id, source_id, dedupe_key, type, received_at, headers jsonb, body bytea, size, signature_status, quarantined, duplicate_count, subject jsonb | **unique(source_id, dedupe_key)**; (workspace_id, received_at desc) |
| `deliveries` | id, event_id, destination_id, status, attempts, next_attempt_at, lease_until, last_status, last_error, delivered_at, replay_batch_id | unique(event_id, destination_id, replay_batch_id); **partial index (destination_id, next_attempt_at) where status in ('pending','retrying','in_flight')** |
| `attempts` | id, delivery_id, started_at, ms, status_code, response_snippet, error_kind, trigger (auto/probe/replay/manual) | (delivery_id, started_at) |
| `incidents` | id, destination_id, opened_at, resolved_at, held_count, notified_open_at, notified_resolved_at | one open per destination (partial unique) |
| `replay_batches` | id, workspace_id, filter jsonb, count, created_at | |
| `worker_heartbeat` | worker_id, seen_at | |

Delivery state machine: `pending → in_flight → delivered`; `in_flight → retrying → in_flight`; `in_flight →(lease expiry)→ pending`; `retrying →(exhausted / non-retryable)→ needs_you → (replay) pending`; plus `cancelled`.

**API surface:** `POST /in/:sourceToken` (ingest) · `GET /api/summary` (status sentence data) · `GET /api/events?status=&source=&q=&cursor=` · `GET /api/events/:id` · `POST /api/events/:id/replay` · `POST /api/replays` (filter) · `GET/PATCH /api/destinations/:id` (pause, resume, url, concurrency) · `GET /api/incidents/:id/report(.csv)` · Practice: `POST /api/practice/send`, `POST /api/practice/burst`, `PATCH /api/practice/receivers/:id` (mode: ok/fail/slow/down-for-N) · `ANY /sandbox/receiver/:id`.

### 5.6 ARCHITECTURE.md: key points per question (write in your own words)

1. **Diagram:** the mermaid above.
2. **Data model:** the table above. Stress that event and deliveries are created in one transaction.
3. **App crashes mid-delivery:** the lease expires after 60 s → the row is due again → resent. The interrupted attempt is visible. If the crash happens *after* the receiver processed but before Backstop recorded it, the receiver sees it twice. If ingest crashes between COMMIT and the 2xx, the provider retries and the dedupe key absorbs it.
4. **Same event twice? Yes** (at-least-once). The developer should dedupe on `X-Backstop-Event-Id` (stable across retries and replays), recording it in a unique-keyed table in the same transaction as the side effect, and should make handlers upsert by object id.
5. **One slow app:** separate lanes, a concurrency cap, a 10 s timeout, per-destination breakers, and a claim query scoped to the destination, so a backlog in one can never starve another.
6. **100x traffic** (≈100 events/s): what breaks first is single-row inserts plus many Vercel function connections on a free Neon compute, followed by payload bloat in Postgres and one worker's throughput. Changes: pooled connections and batched inserts, bodies in object storage (R2/S3), `LISTEN/NOTIFY` or a real queue for wake-ups instead of polling, more worker replicas (SKIP LOCKED already supports that), time-partitioned `attempts`, and paid compute. Longer term, Durable-Object-per-destination on Cloudflare.

---

## 6. Practice Store (demo/test harness)

- **Send a sample:** buttons for Stripe `payment_intent.succeeded` and `checkout.session.completed`, Shopify `orders/updated`, GitHub `push` and `deployment`, using realistic **made-up** payloads (Indian names, ₹ amounts, `evt_`/`gid://` style ids, long line-item arrays, a 40 KB GitHub push with 20 commits for the long-payload test). They're signed with the workspace's test secret so verification is exercised for real.
- **Burst 100:** sends 100 mixed events over 10 s from the server, then shows "100 sent · 100 recorded · 0 missing", counted from the DB rather than client-side.
- **Receivers:** each app has a switch: *Succeed · Fail (500) · Reject (401) · Slow (8 s) · Down for N minutes (503 / refuse)*.
- **"Replay last night":** one click that sets the Orders app to "down for 20 min", switches the demo clock to ×60, and fires about 40 events across 3 sources. Within about 60 seconds the viewer sees retrying → breaker open → probe → paced drain → recovered → affected report. This is the spine of the video.

---

## 7. Design direction

### 7.1 Three directions

| | **A. "Logbook" (recommended)** | B. "Night shift" | C. "Front page" |
|---|---|---|---|
| Idea | A calm paper ledger; time runs left to right | Dark control room | Newspaper headline sentence |
| Type | IBM Plex Sans + IBM Plex Mono (OFL), tabular numerals | Inter + JetBrains Mono | Source Serif 4 headlines + Source Sans 3 |
| Palette | Paper #F6F3EC, ink #1C1B19, muted #6B6760, rule #DDD6C8, delivered #1F7A4D, waiting #B26B00, needs-you #B3261E, recovering #2457C5 | #0F1214, #E6E1D6, amber #E0A100 | #FFFFFF, #111111, single red #C8102E |
| Signature element | **The night strip:** a 24-hour horizontal tape per app, with outage windows as hatched bands and events as ticks. Clicking a band opens that incident's report | Glowing status lights (risky) | Giant status sentence |
| Risk | Must not look like a beige template; keep it dense and precise | Dark + glow reads as AI slop | Can feel editorial rather than operational |

**Recommend A, borrowing C's headline sentence.** It's distinct from Hookdeck/Svix (purple/indigo SaaS) and from Stripe/Shopify branding. Motion only for state changes (150 ms), and a counter that ticks during drain. No gradients, no glow, no emoji. Icons are simple shapes so status never depends on colour alone (● delivered, ◐ waiting, ■ needs you).

### 7.2 Information architecture

- **Now** (home): sentence → Needs-you card(s) → affected summary → app lanes with night strips
- **Events**: virtualized list, grouped by minute during bursts; filter chips (source, app, status); search by id, customer or order
- **Event detail**: summary fields first, then the timeline (arrived → verified → routed → attempts per app with code, ms and response snippet), then the payload viewer collapsed below depth 2 ("Show full 48 KB payload", copy JSON, wrap toggle), raw headers, and replay to a specific app
- **Incidents → Report**: the extra, with CSV and "Copy customer list"
- **Apps**: health, breaker, pause/resume, URL, concurrency
- **Sources**: ingest URLs, secrets, quarantine
- **Practice Store**: a drawer reachable from every screen, so evaluators never need instructions

### 7.3 States and microcopy (plain, specific)

- **Calm:** "All quiet. 214 events in the last 24 hours, all delivered."
- **Retrying:** "Orders app isn't answering (connection refused since 02:14). 37 events are waiting here, safe. Next try in 40 s. You don't need to do anything yet."
- **Needs you:** "Orders app has rejected 3 events with 401 Unauthorized since 08:02. Retrying won't fix this: the app is refusing the signature. Check its webhook secret, then press Retry 3 events."
- **Recovering:** "Orders app is back. Sending 37 waiting events, oldest first, 5 a second. 21 of 37 sent."
- **Recovered:** "Recovered at 08:41. 37 events from 02:14–02:34 delivered late. 9 customers, 11 orders, ₹48,250 affected. See who."
- **Empty:** "No events yet. Point Stripe at `https://…/in/st_8f…` or send a sample payment from the Practice Store."
- **Loading:** fixed-height skeleton rows. On refresh, keep the old data and show "Updating…" in the corner.
- **UI error:** "Can't reach Backstop's API right now. Events are still being received; only this page is affected. Trying again in 5 s."
- **Worker down:** "Deliveries are paused because the delivery worker hasn't checked in for 70 s. Nothing is lost; events are stored and will be sent when it's back."

**Phone:** single column. The Needs-you card is pinned first. Bulk actions in a bottom sheet. Payload viewer with horizontal scroll plus a wrap toggle. Touch targets of 44 px or more. **Keyboard:** `j/k` move, `Enter` open, `r` replay (with confirm), `/` search, `g n` go to Now, `Esc` close; visible focus rings. **Accessibility:** AA contrast, status shown as text + shape, a throttled `aria-live="polite"` drain counter, and support for `prefers-reduced-motion`.

---

## 8. Tests that would hurt most if missing

| Test | What it proves |
|---|---|
| Ingest: no 2xx unless the row exists (simulate a DB throw → expect 503, no partial deliveries) | Write-before-ack |
| Dedupe: the same Stripe `evt_` / Shopify webhook id twice → 1 event, duplicate_count = 1 | Idempotent ingest |
| Fan-out in one transaction: 2 routes → 2 deliveries, or 0 on rollback | Atomicity |
| Lease reclaim: claim, "crash" (don't finish), advance the clock → reclaimed and sent once more | Crash recovery |
| Concurrent claim: two workers, 50 rows → no row claimed twice | SKIP LOCKED correctness |
| Isolation: slow destination (8 s) + healthy one → the healthy one's p95 is unaffected | Requirement 6 |
| Retry classifier table: 500/timeout/429+Retry-After/401/404/410 → correct next state and time | Deliberate failure handling |
| Breaker: 5 failures → open; probe success → half-open → paced drain; probe fail → re-open | Automatic recovery |
| Bulk replay twice with the same batch → no double sends | Replay idempotency |
| Signature: valid / tampered / wrong secret for each provider → accept / 401 + quarantine | Security policy |

**Load script (Day 2, ~10 lines):** a Node script sends 100 signed events with unique ids at 10/s (`for i<100: fetch(...); await sleep(100)`), then calls `/api/events?run=<runId>` and asserts count = 100. Run it against the **live** URL, which is the evaluators' first test. **E2E (manual checklist + optional Playwright):** the evaluators' four tests, in order, on a laptop and a real phone.

---

## 9. Day-by-day plan (≈11 h)

| Day | Hours | Build | Exit criteria | Cut line if behind |
|---|---|---|---|---|
| **1** (the report wrote "Tue 23 Dec"; it is a Wednesday) | 2.5 | Repo, CLAUDE.md, session saving, Next.js skeleton, Neon schema + migrations, ingest (verify, dedupe, transaction), Vercel deploy, worker skeleton + heartbeat on Railway | `curl` to the live URL → row in DB; duplicate → 200 with no new row; worker heartbeat visible | Generic source type |
| **2** | 2.5 | Claim/lease, lanes, classifier, retry schedule + demo clock, breaker + probe + paced drain, sandbox receivers, tests in section 8 (the top 7), load script | Live: receiver down → retries → back → drained automatically; load test 100/100 | Slack notification; 429 handling beyond the basics |
| **3** | 2.5 | Now screen (calm/incident sentence), Events list, Event detail timeline + payload viewer, Apps page, single + bulk replay, Practice Store drawer + "Replay last night" | Evaluator flow works with no instructions on a laptop | Keyboard shortcuts beyond j/k/Enter; Sources page polish |
| **4** | 2 | Affected report + CSV, Needs-you rules + incident notifications, design pass (palette, type, night strip), empty/loading/error states, phone pass | Phone screenshot looks deliberate; messy-data checks (40 KB payload, 500 events, empty) | Night strip becomes a simple list of incidents |
| **5** | 1.5–2 | PRODUCT.md, ARCHITECTURE.md, README (setup, env vars, known problems, hours), PROMPTS.md, Paxel, video, final checks | Everything submitted by 27 Dec; one day of buffer to the 28 Dec deadline | Video retakes |

**Commit strategy:** small commits per working slice ("ingest: write-before-ack + dedupe", "worker: lease reclaim + test"). Never one squashed dump. Tag `v1-submitted`.

**Risk register**

| Risk | Likelihood | Mitigation |
|---|---|---|
| Railway Free sleeps or its credit differs ($1 vs $5 conflict) [53][54] | Med | Heartbeat banner; Fly.io (card) or $5 Hobby ready on Day 1 |
| Neon CU-hours run out (worker keeps it awake) | Low–Med | Cap compute at 0.25 CU; idle poll backoff to 5 s; monitor Day 3 |
| Neon cold start delays ingest | Low | Neon's docs put waking an idle compute at typically a few hundred milliseconds, well within Shopify's 5 s |
| Vercel Hobby limits/terms | Low | Take-home is non-commercial; usage is tiny |
| UI scope creep | High | Cut lines above; the Now screen and Event detail matter most |
| AI generates a default shadcn look | High | Design tokens written in CLAUDE.md before any UI prompt |
| Paxel/Docker on Windows fails | Med | Install Docker Desktop (WSL2) on Day 1; opt out in PROMPTS.md if it fails |

### 9.1 Running the AI-skills part

- **CLAUDE.md rules (Day 1, before code):** the stack and folder layout; "never return 2xx before COMMIT"; "every delivery state change goes through `lib/deliveries.ts`"; "no new dependencies without asking"; "no component library defaults, use tokens in `styles/tokens.css`"; "write the test first for anything in `lib/engine/`"; plain-English copy rules; a banned list (gradients, emoji icons, "supercharge", fake charts).
- **Sessions:** use one tool consistently (e.g. Claude Code, which stores JSONL transcripts under `~/.claude/projects`). Copy the raw sessions into `/ai/sessions/` at the end. Never paste secrets into prompts, because the sessions get submitted.
- **Capture PROMPTS.md moments live** in a scratch file, as they happen: the shaping prompt (likely the "design the data model and failure semantics; challenge my assumptions" prompt); an AI-wrong moment (likely candidates: returning 200 before the insert, retrying 401s forever, `Promise.all` across destinations breaking isolation, forwarding Stripe's signature); a failed prompt and its rewrite; a decision against the AI (paced drain vs immediate bulk retry; quarantine vs drop); and the tools and models used.
- **Second-pass reviews:** after each slice, ask a fresh session to *review* the diff against CLAUDE.md and the test list, and record what it caught.
- **Paxel:** free YC tool; needs Docker running (Docker Desktop, colima or OrbStack); run with a one-line `curl … | bash` upload script, so on Windows use WSL2 or Git Bash where your transcripts live; takes 15–30 minutes; reads Claude Code, Codex CLI, Cursor and opencode transcripts; sign-in is now via a Y Combinator account; a `--project` flag can target one repo, and `--no-repo` skips mounting the repo [55][56][57][58]. **Privacy:** YC says file bodies stay local in the container and only aggregate metrics and metadata upload. A Hacker News-posted copy of the script shows session summaries made via a cloud model through a YC proxy, with regex code redaction [56][59]. One critical write-up disputes the "code never leaves" claim [60]. If uncomfortable, opt out and say so in PROMPTS.md (the brief allows it). Pick one thing in the report to disagree with, honestly.

### 9.2 Demo video (≤5 min)

0:00 Riya's morning in one sentence → 0:20 the calm Now screen → 0:40 Burst 100 → "100/100 recorded" → 1:10 "Replay last night": retrying, breaker, probe, paced drain, recovered (Analytics lane stays healthy) → 2:30 affected report, copy customer list → 3:00 Needs-you: flip the receiver to 401, show the card and the fix → 3:40 event detail timeline with a 40 KB payload; quick phone view → 4:15 one architecture slide (diagram + crash answer) → 4:45 what was cut, and why.

### 9.3 Submission checklist

Live URL (no login; sandbox per visitor) kept up 14 days · repo with real history · README (setup, env vars `DATABASE_URL`, `DATABASE_URL_DIRECT`, `WORKER_ID`, `APP_SIGNING_SECRET`, known problems, hours) · PRODUCT.md · ARCHITECTURE.md · `/ai` (raw sessions, Paxel report or opt-out, PROMPTS.md) · video link · hours spent.

### 9.4 The 45-minute call

**Likely questions:** why Postgres and not a queue; walk through the claim query; what if two workers grab the same row; what happens if Vercel returns 200 but the commit failed (it can't: show the code order); why 401 + quarantine; how the breaker decides; where isolation lives; what the 100x plan is; what you overrode from the AI.

**Likely live changes** (practise each once): change the retry schedule or add a cap; make 409 retryable or not; add a column (attempt duration) to the timeline; add a new source type with its dedupe header; add a filter to the Events list; change the breaker threshold and update its test; add a custom header to deliveries. Keep the engine in about 4 small files (`ingest.ts`, `claim.ts`, `send.ts`, `classify.ts`) so each change touches one file and one test.

### 9.5 PRODUCT.md: key points (your words)

Riya's real problem is not knowing what she missed or who it hurt, under time pressure. The most important thing she needs is to *answer that customer and be sure nothing else is missing*. Today people use provider dashboards (three different ones, with 3-day, 15-day and 30-day windows), DIY queues, or gateways that speak in attempts. Backstop speaks in incidents and customers and recovers at a safe pace. Cover: the extra and why; ideas rejected (receipt check, schema diff, transforms); look and feel, and what changed from the AI's first version (e.g. a generic card grid replaced by a sentence + night strip); next steps (provider reconciliation ledger, silence detection); and how you'd know it worked (time from customer email to answer; % of incidents closed with zero clicks; zero events lost in load tests).

---

## 10. Caveats

- **Hosting limits move fast.** Railway's own pages conflict ($5 vs $1/month) [61][54]. Vercel Schedules and Queues are beta [42][62]. Koyeb free status is disputed. Cloudflare's 1-minute cron minimum is implied by its 5-field syntax rather than stated outright [47]. Re-check each on Day 1 before committing.
- **Stripe's exact timeout and retry intervals are not officially published.** The intervals some guides quote (5 min, 30 min, 2 h…) come from third parties [5][63]. The exact `Stripe-Signature` header grammar was not re-fetched; confirm it against Stripe docs when coding verification.
- **Svix's own pricing page resolves the earlier conflicts** (Free 7-day retention, Basic from $20 with 30 days, Professional from $490 with 90 days), but much of the 2026 market content is written by competing vendors.
- **The market critique is a reasoned hypothesis**, not a user study. No HN/Reddit complaint threads were collected in this pass.
- **The affected report is only as complete as what Backstop received.** Say so in the product and the docs.

---

## Sources

1. https://hookdeck.com/webhooks/platforms/guide-to-stripe-webhooks-features-and-best-practices
2. https://shopify.dev/docs/apps/build/webhooks/verify-deliveries
3. https://docs.github.com/en/enterprise-server@3.20/webhooks/using-webhooks/handling-failed-webhook-deliveries
4. https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries
5. https://hookdeck.com/webhooks/stripe/guide-duplicates-ordering-retries-timeouts
6. https://dev.to/instawebhook/reconciling-missed-webhooks-after-provider-auto-disable-polling-gaps-cursor-windows-and-replay-3kj9
7. https://eventdock.app/blog/shopify-webhook-reliability-orders-missing
8. https://shopify.dev/changelog/updates-to-webhook-retry-mechanism
9. https://shopify.dev/apps/webhooks/https
10. https://securestartkit.com/blog/stripe-webhook-retries-missed-events-nextjs
11. https://hookdeck.com/webhooks/shopify
12. https://www.the-meridian.ai/blog/reliable-shopify-webhooks
13. https://dev.to/thomas_cinfolog/shopify-deletes-api-created-webhook-subscriptions-after-8-failures-an-n8n-safety-net-no-code-node-4ab8
14. https://zaidahmaddev.com/blog/shopify-webhook-hmac-verification-failed-causes-fixes
15. https://webhooker.eu/blog/stripe-webhooks-guide
16. https://dev.to/sy_babayev_faaaca67391beb/why-your-stripe-webhooks-vanish-after-the-3-day-retry-window-and-how-to-fix-it-17mj
17. https://anyhook.net/blog/shopify-webhook-subscription-deleted
18. https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks
19. https://stripe.com/docs/api/events/list?javascript=false
20. https://docs.stripe.com/events/manage-webhook-endpoints.md
21. https://shopify.dev/docs/apps/build/webhooks/best-practices
22. https://hookdeck.com/webhooks/github/guide-duplicates-ordering-retries-timeouts
23. https://anyhook.net/blog/shopify-webhook-retry-schedule
24. https://community.shopify.dev/t/webhook-for-create-failing-77-of-the-time-500-errors/12920
25. https://hookdeck.com/webhooks/guides/hookdeck-the-modern-queueing-solution-for-your-webhooks
26. https://webhooker.eu/blog/hook0-vs-hookdeck
27. https://devops-daily.com/comparisons/svix-vs-hookdeck
28. https://www.hook0.com/webhook-cost-comparison
29. https://www.hook0.com/hook0-vs-hookdeck
30. https://github.com/frain-dev/convoy
31. https://repocloud.io/details/Convoy/
32. https://openapps.pro/apps/convoy
33. https://www.swytchcode.com/content/hookdeck-alternatives-for-replaying-agent-webhooks
34. https://upstash.com/qstash
35. https://cloudchangelog.com/cloudflare/2026-02-04-queues-free-plan
36. https://anyhook.net/blog/hookdeck-alternatives
37. https://meetploy.com/blog/is-vercel-free
38. https://vercel.com/docs/cron-jobs/usage-and-pricing
39. https://getvoroa.com/blog/vercel-cron-jobs/
40. https://encore.dev/articles/vercel-cron-jobs
41. https://crontap.com/blog/vercel-cron-hourly-limit-and-how-to-beat-it
42. https://dev.to/stormedo/vercel-cron-on-the-hobby-plan-cron-jobs-vs-schedules-42kl
43. https://github.com/dbarjs/juntospelogedielson/issues/6
44. https://freetier.wiki/services/cloudflare-durable-objects/
45. https://developers.cloudflare.com/workers/platform/limits/index.md
46. https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/partials/durable-objects/durable-objects-pricing.mdx
47. https://developers.cloudflare.com/workers/configuration/cron-triggers/
48. https://park23.io/insights/supabase-free-tier-limits/
49. https://runhooks.app/blog/preventing-supabase-free-tier-pausing/
50. https://agentdeals.dev/hosting-free-tier-comparison-2026
51. https://docs.railway.com/pricing/plans
52. https://agentdeals.dev/vendor/cloudflare-durable-objects
53. https://agentdeals.dev/vendor/railway
54. https://docs.railway.com/pricing/free-plan
55. https://paxel.ycombinator.com/
56. https://paxel.ycombinator.com/data-handling
57. https://paxel.ycombinator.com./
58. https://www.everydev.ai/tools/paxel
59. https://news.ycombinator.com/item?id=49039448
60. https://explainx.ai/blog/y-combinator-paxel-ai-coding-habits-profiler-builder-reports-2026
61. https://railway.com/pricing.md
62. https://github.com/rmartz/personal-budget/issues/844
63. https://www.cevrynt.com/blog/stripe-webhook-signature-verification-errors-timeouts-retries
