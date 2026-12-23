# Backstop — five-day implementation plan

**Target effort** 12 hours across December 24–28, 2026, including setup and submission. Keep the live URL available for at least 14 days after submission, through January 11, 2027 if submitted on December 28.

**Status** Design reviewed on December 23. The application, deployment and live performance checks are still to come.

[Assignment checklist](REQUIREMENTS.md) · [Original Claude plan](PLAN.claude.md) · [Draft 3 design](design/backstop.md) · [Research](research/findings.md) · [Submission checklist](SUBMIT.md)

## 1. What Riya should be able to do

Open Backstop after an outage, find a customer's order, see which app accepted the event, and safely resend only what still needs attention. Three questions should be answerable from the first screen.

1. What went wrong?
2. Which customers might still need help?
3. What can I safely do now?

Keep the customer-first approach, atomic ingestion, independent delivery per app and carbon-copy docket design. The previous estimate was 13.25 hours before setup, real destination configuration and external alerts. Protect those capabilities by simplifying recovery rules, reporting and configuration.

### Decisions from the review

| Change | Practical benefit |
|---|---|
| Replace the strike algorithm with explicit HTTP handling and a circuit breaker per app | Predictable handling of outages, rejected events and intermittent failures |
| Derive delayed deliveries from attempt history and timestamps | One isolated failure remains visible the next morning even if it never opened a circuit |
| Use a real 20-second demo outage | Reviewers can watch recovery without learning a second clock |
| Give Riya a copyable list of outstanding customers and orders | She can follow up without relying on questionable revenue totals |
| Include an operator-configured HTTPS destination and external alerts | A real integration works without exposing arbitrary forwarding to public visitors |
| Use preconfigured provider inputs and a generic HTTP address | Demonstrates realistic ingestion without building a settings product |
| Use Standard Webhooks signing and fixed app-level limits | Easier verification and a smaller delivery engine |
| Put integration instructions in a drawer | More time for the recovery experience on desktop and mobile |

### Evidence and limits

[Hookdeck groups issues and supports bulk retries](https://hookdeck.com/docs/issues), and its [custom columns](https://hookdeck.com/docs/events#custom-columns) expose payload fields. [Svix Ingest](https://docs.svix.com/ingest/receiving-with-ingest) also supports inspection and recovery. Backstop's product bet is that a prepared list of customers, orders and outstanding actions saves Riya time during an incident. Treat this as a hypothesis to test. Record firsthand observations separately from documentation research.

[Stripe retries for up to three days in live mode](https://docs.stripe.com/webhooks). [GitHub does not automatically redeliver failures](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries). [Shopify recommends reconciliation](https://shopify.dev/docs/apps/build/webhooks#implement-reconciliation-jobs) because webhook delivery can fail entirely. Backstop's durability promise starts when it accepts an event. Fetching missing events from upstream providers is the next major feature.

## 2. Product and design

### The extra feature — customer follow-up

The brief already asks how many customers were affected. Go one step further and give Riya a list she can use to investigate and contact them.

Example of the Now screen during recovery, using made-up data only.

> **Orders is back. 34 of 37 delayed events have been accepted.**
>
> Three orders still need checking.

| Customer | Order | Delivery status |
|---|---|---|
| Kavya Shah | #1042 | Accepted at 08:41 |
| Arjun Mehta | #1043 | Retrying in 8 seconds |
| Mira Rao | #1044 | Needs attention · 422 |

**Copy outstanding customers** · **View delayed events**

- Include deliveries with any failed attempt or a wait of at least ten seconds. Show outstanding work across all ages and delayed deliveries recovered in the past 24 hours.
- Group by normalized email across Stripe and Shopify. Count each address once, show order references and the worst current delivery state, and list unidentified events separately.
- Limit customer reporting to apps marked customer-facing. Selecting a customer opens the matching events and their app-specific attempts.
- Copy only outstanding customers and their order references and states. Avoid money totals and claims about lost revenue.
- State what is known. An HTTP 2xx confirms that an app accepted a request. It does not establish fulfilment or whether a customer experienced harm.

### Interface

| Surface | Purpose |
|---|---|
| Now | Lead with a status sentence, then actionable alerts, app health and customer follow-up |
| Events | Search by name, email, order or event ID. Filter by app and state. Page through 50 events at a time |
| Event detail | Arrival time, original payload, relevant headers and a timeline per app with status, duration, error and response preview for every attempt |
| Practice and integration drawer | Samples, receiver controls, public test address, example request and integration instructions |

Use the carbon-copy docket direction in [design section 8](design/backstop.md). Keep Archivo and Spline Sans Mono, coloured app tabs, ruled rows, receipt stamps and restrained motion. Use words and shapes alongside state colours. Give the status sentence and next safe action the strongest visual weight.

Sketch the quiet and mid-outage states at 375 px and 1280 px. Keep old data during refresh and show when it became stale. Cover loading, empty, error and 500-event states. Support keyboard navigation, visible focus, reduced motion, wrapped payloads and 44 px touch targets. Capture the first design before refining it.

### Practice without a server

Each visitor opens an isolated practice store with Orders and Analytics. Both are real HTTP receivers. Send signed sample requests through the same public ingestion route used by integrations. Use fictional data throughout.

| Control | Result |
|---|---|
| Send one | Stripe payment, Shopify order or GitHub event, including a large payload example |
| Send 100 | Make 100 HTTP requests over ten seconds. Reconcile accepted IDs with stored rows |
| Working | 200 |
| Temporarily unavailable | 503 until restored |
| Slow | Wait eight seconds, then accept |
| Rejecting events | 422, requiring manual recovery |
| Authentication failure | 401 with an actionable alert |
| Simulate an outage | Orders returns 503 for 20 real seconds while samples arrive, then returns to working |

A 503 demonstrates automatic recovery. A 422 followed by switching to Working demonstrates single and bulk manual recovery. The evaluator must be able to try both paths independently.

Expire temporary receiver modes server-side after 30 minutes of inactivity. Continue processing pending deliveries with the browser closed. Poll the UI every two seconds while visible.

## 3. Technical architecture

```mermaid
flowchart LR
    A[Stripe / Shopify / GitHub / Custom] --> B[Next.js ingestion on Vercel]
    P[Practice controls] --> B
    B -->|Atomic transaction| C[(Supabase PostgreSQL)]
    C -->|Committed| B
    B -->|HTTP 2xx after commit| A
    C -->|Claim due work| D[Node.js worker on Railway]
    D --> E[Orders practice app]
    D --> F[Analytics practice app]
    D --> G[Operator workspace HTTPS app]
    D --> H[Practice inbox or configured alert webhook]
    D -->|Attempts and results| C
    I[Now and Events] --> B
```

Use TypeScript, Next.js, custom CSS, PostgreSQL with `pg`, a separate Node worker and Vitest against an isolated real PostgreSQL database. Keep the durable work queue in PostgreSQL. No additional queue service, ORM or orchestration framework is needed for this workload.

### Hosting and cost

| Service | Decision and check |
|---|---|
| Vercel Hobby | Serve pages and receive events. [Hobby cron runs at most daily](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing), so the worker handles retries |
| Supabase Free | Separate live and test projects. Allow for the [500 MB database limit and inactivity policy](https://supabase.com/pricing). Reserve storage for pending deliveries and attempts |
| Railway | Run one persistent worker. Verify outbound database and HTTPS access on day one. [Trial restrictions and credit exhaustion](https://docs.railway.com/pricing/free-plan) can interrupt service |

Locate services close together. Use the [Supabase transaction pooler](https://supabase.com/docs/guides/database/connecting-to-postgres) for Vercel without named prepared statements, and the session pooler for the worker and migrations. Set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=15` and handle shutdown gracefully. Reconnect after temporary database errors with backoff.

Prefer free tiers. Check projected consumption after 24 hours and again before submission. If necessary, allow up to US$5 total for the worker, with [usage limits and warnings](https://docs.railway.com/pricing/cost-control). Verify the trial covers the review period or switch plans and redeploy before it ends. A hard limit can stop service, so monitor credit and the worker heartbeat.

### Data model

| Table | Responsibility |
|---|---|
| `workspaces` | Private sandbox, limits and activity |
| `sources` | Receiving tokens, provider type, verification and refusal counts |
| `apps` | Destination configuration, customer-facing flag, receiver mode, rate limits and circuit state |
| `events` | Immutable original payload, safe headers, sender identity, repeat count and extracted business fields |
| `deliveries` | One current state per event and app, scheduling, lease ownership and timestamps |
| `attempts` | History of every HTTP request, its outcome and bounded response preview |
| `notices` | Grouped intervention alerts, resolution and notification delivery history |
| `worker_heartbeat` | Last successful worker check-in |

Every new event goes to every active app in its workspace. Defer selective routing. Derive customer follow-up from deliveries and attempts, eliminating the separate incident and incident-membership tables in draft 3.

### Receiving an event

1. Resolve the source, enforce a 1 MB body limit and verify provider signatures against the raw bytes. Reject invalid signatures before deduplication. Keep refusal counts without storing forged events.
2. Extract optional customer and order fields defensively. Unrecognized shapes must still be saved. Store the original bytes and only safe request headers.
3. Use the sender identity below. Generate a fresh identity if absent. Never infer duplicates from matching bodies.
4. In one transaction, save a new event and one delivery per app, or increment the existing event's repeat count. Enforce workspace and shared storage limits atomically, leaving headroom for existing work.
5. Return HTTP 200 with `{ id, repeat }` only after commit. Return 503 if persistence cannot be confirmed. Explain pre-acceptance quota refusals with 429.

| Source | Identity |
|---|---|
| Stripe | Body `id` |
| Shopify | `X-Shopify-Webhook-Id` |
| GitHub | `X-GitHub-Delivery` |
| Custom | Optional `Idempotency-Key` |

Enforce uniqueness on `(source_id, dedupe_key)` and `(event_id, app_id)`. This follows the [transactional outbox pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html). The receiving endpoint remains available during worker downtime.

### Delivery and recovery

Use an independent [circuit breaker](https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker) per app. The [previous simulation](design/reviews/00-responses.md) found that the strike algorithm could move 27 of 40 valid deliveries to manual intervention during one prolonged crash-loop scenario. The revised policy needs its own tests. Earlier simulation timings do not validate it.

| Response | Action |
|---|---|
| 2xx | Mark delivered |
| 408, 425, 5xx, timeout or network failure | Retry with backoff and jitter |
| 429 | Honour `Retry-After` for that app, using 30 seconds if missing or invalid |
| 401, 403 | Open a configuration alert immediately and probe for recovery |
| 410 | Pause the app until the operator restores it and explicitly retries |
| Other 4xx, including 422 | Mark that delivery `needs_you` for manual recovery |
| 3xx | Require attention and never follow redirects |

- Allow five simultaneous requests and ten starts per second per app. Use a ten-second request timeout. Never wait for one app before scheduling another.
- Retry temporary failures after approximately 5, 15, 30 and 60 seconds, then back off to five minutes. Three consecutive transient failures hold the app. Send one rotating probe after 15 seconds, then 30 seconds, then every 60 seconds. Extend to five minutes after 30 minutes of outage.
- A successful probe reopens the lane and releases its backlog within the same limits. Keep transient failures recoverable. Alert on any delivery outstanding for 30 minutes, even when other deliveries succeed or a rate limit is active.
- Preserve a stable `webhook-id` and sign each outgoing attempt with a fresh timestamp using [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md). Forward the original body. Document unordered, at-least-once delivery and receiver-side deduplication in the same transaction as business work.

### Crash safety and manual recovery

Claim due work under the app row lock with [PostgreSQL row locking and SKIP LOCKED](https://www.postgresql.org/docs/current/sql-select.html). Assign a unique ownership token and a 30-second lease, write the attempt and commit before making an HTTP request.

Reclaim expired leases and record interrupted attempts as unknown. Late results may complete their own historical records. Only the current lease owner can change delivery state. Keep a recoverable probe deadline and allow at most one live probe, including during deploys and repeated clicks. Check rate limits and remaining capacity under the lock.

Offer **Send again** for one rejected delivery, **Retry all** for outstanding deliveries to one app, and **Try now** for a held app. Requeue eligible work in place. Skip active leases and delivered copies. Respect the app's rate limit and make repeated clicks idempotent. Show the number actually requeued.

### Alerts and external destinations

Use two built-in apps in each practice store. Provide a separate operator workspace with a real, environment-configured HTTPS destination and a Slack-compatible alert webhook. Visitors can use their private test input without configuring a server.

Keep external URLs and secrets server-side. Prohibit redirects and arbitrary visitor-supplied URLs. Separate public practice traffic from operator integrations, following [OWASP's guidance on trusted destinations](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).

Derive in-app intervention cards from persisted state even when no work is due. Group notifications per app. Record one opening notice and one resolution notice per alert episode. Retry failed notifications independently. Route practice alerts through a real HTTP request to a built-in inbox. Display a stale-worker warning when its heartbeat is more than 20 seconds old.

## 4. Five-day schedule

| Day | Hours | Work | Finish when |
|---|---:|---|---|
| Thu Dec 24 | 2.50 | Align the design and working rules, initialize Git, capture sessions, deploy the skeleton, create schema, receiving routes, fixtures and load test | All 100 live test events are accounted for |
| Fri Dec 25 | 2.75 | Worker, independent app delivery, retries, leases, circuit breaker and receiver modes | Recovery succeeds with the browser closed |
| Sat Dec 26 | 2.50 | Practice controls, Now screen, alerts and customer follow-up | A visitor can generate an outage and identify affected orders |
| Sun Dec 27 | 2.50 | Event history, single and bulk recovery, operator integration, phone and keyboard checks, visual refinement | All assignment scenarios pass on the deployment |
| Mon Dec 28 | 1.75 | Documents, AI session review, Paxel, video and private-window checks | Every submission link works |
| **Total** | **12.00** | **Includes setup and submission** | |

The estimates assume AI-assisted implementation. Keep dependencies and large build artifacts on D. Gather screenshots, research notes, actual hours and AI evidence as work progresses. Run the twenty-minute outage test while doing other work.

Review elapsed time after day two. If behind, cut these items in order.

1. The automated 20-second outage shortcut. Keep manual receiver controls.
2. Secondary sample variants for each provider.
3. Extra motion and drawer polish. Keep accessible integration instructions.
4. The copy action. Keep the actionable customer list.

Protect durable ingestion, independent delivery, automatic recovery, alerts, manual recovery, event history and mobile usability. Defer money totals, QR codes, routing rules, arbitrary destination editing, a simulated clock, guaranteed ordering and upstream reconciliation.

## 5. Release acceptance tests

| Scenario | Required result |
|---|---|
| 100 events within ten seconds, then 100 at once | 100 successful responses per run, matching stored event IDs and expected app deliveries. Report failures separately |
| Simultaneous repeats from one sender | One event and one delivery per app |
| Identical bodies without sender IDs | Separate events |
| Invalid signature, then valid event with same ID | Rejection cannot block the valid event |
| Failure before commit | No successful acknowledgement or partial fan-out |
| Orders down for 20 minutes with the tab closed | Automatic recovery without lost or prematurely abandoned events |
| Slow or failing Orders with 100 queued | Healthy Analytics receives the new event within three seconds |
| Worker dies during a send or probe | Expired work is reclaimed. Unknown outcomes remain visible |
| Two workers, a late result or repeated probe clicks | No overlapping ownership, stale overwrite or duplicate live probe |
| One app returns 429 with a long wait | Only that app pauses. Its intervention alert still appears when due |
| 100 events rejected with 422, then receiver restored | Recover one and then the remainder without resending to Analytics |
| One isolated failure followed by recovery | The next morning's customer list still links to the correct attempts |
| Alert receiver unavailable | Delivery continues and alert retries are visible |
| Two workspaces and an operator integration | No cross-workspace access or public traffic sent to operator destinations |
| Phone, keyboard, long payloads, empty states and 500 events | All primary actions remain usable without instructions |

Test policy transitions with controlled time and concurrency against real PostgreSQL. Repeat the assignment's four tests on the live URL. At 100 times traffic, assess per-app throughput and backlog growth alongside ingestion throughput, database contention and queue age before recommending scaling changes.

## 6. Elephant–Goldfish workflow and submission

Before engine implementation, reconcile [the draft specification](design/backstop.md) and [working rules](../CLAUDE.md) with this plan, especially the retry policy, reporting, alerts and cut line. Keep the original reviews and simulation as historical evidence.

- **Elephant** owns the specification, product decisions and integration.
- **Design Goldfish** independently reviews changed rules before implementation.
- **Code Goldfish** reviews critical diffs and tests from file paths and spec sections alone.
- **User Goldfish** tries recovery on the deployed URL at desktop and phone widths and with a keyboard, without coaching.

Use the [reviewer instructions](agents/goldfish-design.md), [code review checklist](agents/goldfish-code.md) and [usability task](agents/goldfish-user.md). Record accepted and rejected findings with reasons. Write failing tests first for critical paths. Read each diff, commit one idea at a time and try the deployed result.

### Submission checklist

- [ ] Start real Git history on day one. Record hours and save the initial design screenshots.
- [ ] Save the original Claude.ai conversation, Claude Code sessions, Codex planning and implementation sessions, and subagent sessions. The [export script](../scripts/export-sessions.mjs) collects Claude Code automatically. Copy only project-specific Codex and Claude.ai transcripts separately.
- [ ] Remove secrets and personal information. Run `node scripts/export-sessions.mjs --check` and inspect files manually. Preserve failed prompts and rough exchanges.
- [ ] Keep [AI notes](../ai/notes.md) as decisions happen. Write the required prompt reflections in your own words, including a genuine correction, failed prompt and decision against AI advice.
- [ ] Write the one-page PRODUCT.md and ARCHITECTURE.md in your own words. Describe what actually shipped, what changed after testing and what was cut.
- [ ] Verify README setup from a clean clone. Document environment variables, failure modes, caveats, assumptions and hours.
- [ ] Review Paxel privacy terms before opting in. If using it, start the project-only report early on day five and allow 15–30 minutes while completing the video and documents. If declining, explain the choice in PROMPTS.md as the brief permits.
- [ ] Record a video under five minutes showing a payment, failure, unaffected Analytics, automatic recovery, a rejected event, manual recovery, the customer list and one design decision.
- [ ] Check the live URL, repository and video in a private browser window. Verify storage, worker heartbeat and credit throughout the 14-day review period.

Use the [submission checklist](SUBMIT.md) for remaining logistics. Replace the old accelerated-clock demonstration with the real outage and 422 recovery sequence above.
