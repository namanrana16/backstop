# How Backstop delivers an event

Postgres is the queue. The receiving route saves the payment and creates its delivery rows in one transaction. Once the sender hears 200, a worker can pick up the work even if the web server dies.

```mermaid
flowchart TD
    S[Stripe, Shopify, GitHub or Custom] -->|POST| R[Next.js receiving route on Vercel]
    R -->|Verify and save raw bytes plus deliveries| D[(Postgres on Supabase)]
    D -->|Commit succeeds| R
    R -->|200 and event ID| S
    W[Railway worker] -->|Claim due work and record each try| D
    D -->|Leased copies| W
    W -->|Signed POST| O[Orders app]
    W -->|Signed POST| A[Analytics app]
    D -->|Events, attempts and alerts| U[Now and Events]
```

## What is stored

- Each workspace owns its sources and apps. The `events` table stores raw bytes, selected headers and searchable customer fields. The source and sender ID identify repeats. Missing IDs get fresh keys. A Custom key with different bytes gets 409.
- Each event gets one `deliveries` row per active app, tracking state, next try, lease and resend generation. `attempts` records timing, status or error and up to 2 KiB of each response.
- The app row tracks when to probe a paused app and when a rate limit expires. `alerts` tracks incidents and notifications. The follow-up list is derived from delivery records.

## Where a crash can leave us

Before commit, a crash leaves the sender without a success response. After commit, a lost response is safe to retry with the same sender ID. If the worker is down, saved events wait.

The worker commits a **30-second lease** and an attempt before making the HTTP call outside the transaction. If it dies, another worker can reclaim the delivery on expiry. A late failure cannot overwrite a newer claim. A late success can settle the same generation. A manual resend starts a new generation.

Orders might save an order just before the worker dies. Delivery is **at least once** and order can change. Verify the signature and timestamp. Store `webhook-id` under a unique constraint in the same transaction as the business change. For an already committed ID, return 2xx without repeating the work.

## Why Analytics keeps moving

Each app has its own lane with five requests in flight, ten starts per second and a ten-second deadline. Three consecutive qualifying failures across at least two events put that lane on hold. One copy at a time tests recovery. After a 429, the worker uses a bounded wait based on `Retry-After`. A 422 stops that copy for review. A 503 keeps retrying. The worker, database and practice memory budget are still shared.

## What breaks at 100 times the load

At 100 times the assignment’s burst rate, each subscribed app gets 1,000 jobs a second but can start only ten. The backlog grows by at least 990 per second per app. That’s an estimate from the limits. I haven’t tested that volume.

I’d measure queue age, agree on capacity with each receiver, then tune the limits and add workers. I’d also measure contention on the workspace row during intake and growth of the attempts table before batching writes or partitioning history.

[Delivery rules](lib/engine/policy.ts) · [Claim and recovery logic](lib/engine/lane.ts) · [Design and failure cases](docs/design/backstop.md)
