# Research findings the design relies on

Collected 23 December 2026 with Claude's research tool. The report it comes from is [full-report.md](full-report.md). Raw material for PRODUCT.md. Rewrite in your own words before using any of it there.

## How the senders behave when a delivery fails

| | Stripe | Shopify | GitHub |
|---|---|---|---|
| Retries | Up to 3 days in live mode, spacing out over time | 8 over 4 hours | None |
| Time allowed to answer | Not published | 5 s in total | 10 s |
| After repeated failure | Endpoint can be disabled, with an email | Subscriptions made through the Admin API are deleted; ones in `shopify.app.toml` stay | Nothing changes |
| Id to spot repeats | `id` in the body | `X-Shopify-Webhook-Id` | `X-GitHub-Delivery` |
| Getting events back | Events API, 30 days | No resend. Query current state with the Admin API | Redeliver by hand or API, 3 days |

Official sources:

- Stripe: [listing events](https://stripe.com/docs/api/events/list), [managing endpoints](https://docs.stripe.com/events/manage-webhook-endpoints.md)
- Shopify: [retry change](https://shopify.dev/changelog/updates-to-webhook-retry-mechanism), [verifying deliveries](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries), [best practices](https://shopify.dev/docs/apps/build/webhooks/best-practices)
- GitHub: [failed deliveries](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries), [redelivering](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks)

Watch out: many blog posts still give Shopify's old rule of 19 retries over 48 hours. Shopify's deletion rule and Stripe's disabling rule reached us partly through third-party guides, so open the official pages before quoting either.

## Existing products

| Product | What it does well | Gap for Riya (opinion) |
|---|---|---|
| Hookdeck | Hosted gateway for incoming events. Groups failures into issues, bulk retry, rate control. Can show payload fields, such as a customer's email, as [columns in its event list](https://hookdeck.com/docs/events) | Riya has to set that up and work out the list of people herself. Free plan keeps 3 days |
| Svix Ingest | Receives, stores, retries, replays | Log viewer for developers |
| Convoy | Open source, retries, rate limits, circuit breaker | Someone has to run it |
| Inngest, Trigger.dev | Retries your own code reliably | Not a delivery layer for several apps |
| Upstash QStash | Delivers HTTP messages with retries | It is the core we were asked to build, so we can't use it |
| Own queue and worker | Correct, cheap | Nobody builds the screen that says what happened last night |

Shared gap, in our view: the raw material is there, but none we found turns an outage into a list of people to follow up, with a state for each. No user interviews or complaint threads were collected, so call this a reasoned view, not evidence. **Try Hookdeck's and Svix's free plans yourself for 20 minutes before writing PRODUCT.md.** First-hand notes will be worth more than this table.

## Hosting

| Host | Fact that matters | Certainty |
|---|---|---|
| Vercel Hobby | Classic cron runs once a day, so it can't drive retries | Good |
| Supabase free | 500 MB, two projects, paused after a week without activity. [Pricing page](https://supabase.com/pricing) lists no compute-hour limit | Good |
| Neon free | 100 CU-hours a month, sleeps after 5 idle minutes. A worker that polls keeps it awake and uses that up in about 17 days | Good |
| Railway settings | `railway.json` is deprecated and stops working on 1 January 2027, inside the 14 days ([docs](https://docs.railway.com/reference/config-as-code)). Use the dashboard. Without `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` a deploy kills the worker with no warning | Good |
| Body size | Vercel takes 4.5 MB, GitHub can send 25 MB and doesn't retry | Good |
| Railway free | $5 of credit a month, no card, one project with 3 services, region chosen for you ([docs](https://docs.railway.com/pricing/free-plan)). A service with steady outbound traffic doesn't sleep | Good, but an older page said $1. Look at the dashboard |
| Render free | Sleeps after 15 idle minutes, about a minute to wake. Shopify gives up after 5 s, so never receive events here | Good |

## Where the design departs from the research report

The report proposed a design. Working through it turned up problems, and the spec differs on purpose:

| Report | Problem | Spec |
|---|---|---|
| No event id: use a hash of the body | Two identical real events would become one, which is a lost event. A tester sending 100 identical bodies would see 1 | Random key |
| Refused requests stored as events with a flag | A forged request using a real id would block the real event | Counted, never stored as events |
| Probe with the oldest event | One broken event keeps a healthy app on hold for ever | Rotate the probe |
| Give up after a number of tries | Good events are lost to Riya's attention in a long outage | Never give up on a temporary failure |
| Ask for Riya after 10 minutes of outage | We read the brief's 20-minute outage as a short one, which should heal alone | 30 minutes |
| A separate delivery row for each resend, with a unique key that includes a nullable column | Postgres treats nulls as different, so the key doesn't prevent duplicates | One delivery per event and app, ever |
| Lease with no owner | A stalled worker could overwrite the result of the one that replaced it | Lease token |
| Add up money across all events | Stripe and Shopify describe the same purchase, so totals double | Stripe payments only, once each |
| Neon, kept awake by the worker | Runs out of free hours before the 14 days are up | Supabase |
