# Backstop

Backstop saves incoming webhooks before acknowledging them. If Orders goes down, Analytics keeps getting its copies. When Orders returns, Backstop retries the backlog and lists the customers whose events arrived late.

**[Open Backstop](https://backstop-webhooks.vercel.app)** · [Product decisions](PRODUCT.md) · [Architecture](ARCHITECTURE.md)

No account or server setup is needed. Open a practice store to try two simulated apps with made-up customers. Keep its private address to yourself.

## Try it in two minutes

1. Press **Send a sample payment**. Open **Events** and search for `1042` to see the original payment and both delivery histories.
2. Return to **Now**, open **Practice** and choose **Simulate an outage**. Orders app goes down for 20 seconds while 8 events arrive. Watch it hold, come back and catch up with no clicks. Analytics app carries on.
3. Set Orders app to **Turning events down (422)** and send something. Set it back to **Working** and press **Send it again**.
4. Fixed an order by hand instead? **I've handled this** takes it off the list. **Send again** undoes that.
5. Search **Events** for a customer's name and open one to see every try and every answer. Or pick one app, **Needs you** and the time of the outage, and send just those again.

For a bigger recovery, set Orders to 422 and choose **100 in 10 seconds**. Check the saved and missing counts. Switch back to **Working**, send one rejected copy from its event page, then send the remaining group from **Now**. To compare a late answer with a timeout, try **Slow (8 seconds)** and **Times out (12 seconds)** with a fresh payment each.

For a scripted test, open **Practice → Use your own script** and copy the Custom receiving address. The load script sends 100 events over ten seconds and checks each acknowledged ID by repeating its key. It exits with an error if any request was refused or any ID could not be confirmed.

```
node scripts/load.mjs <that address>             # or add --at-once
```

`npm run live` checks the deployed site with 5 requests, and `npm run live -- full` plays the whole story in one practice store. [What they check, and what they cost on the free plans](docs/LIVE-TESTS.md).

## Run it on your computer

Use Node 22.12–24, Git and two PostgreSQL 15+ databases. Point `DATABASE_URL` and `DATABASE_URL_DIRECT` at your development database. Give `TEST_DATABASE_URL` its own disposable database. **The tests truncate tables.** Set `PUBLIC_URL` to `http://localhost:3000` when running locally.

```
node scripts/setup.mjs     # packages, .env.local, checks
                           # now fill in .env.local
npm run migrate            # tables in the configured development database
npm run migrate -- --test  # tables in the test database
npm run dev                # terminal 1, leave running
npm run worker:dev         # terminal 2, leave running
```

Run `npm run doctor` after filling in the settings. To check a release in a separate checkout with its own test database, follow the [CI workflow](.github/workflows/test.yml). After installation and test migration, run `npm run typecheck`, `npm test`, `npm run test:scripts` and `npm run build`.

### Environment variables

| Name | Used by | Meaning |
|---|---|---|
| `DATABASE_URL` | Site | Postgres. On Supabase, the transaction pooler, port 6543 |
| `DATABASE_URL_DIRECT` | Worker, migrations, operator command | The same database. On Supabase, the session pooler, port 5432 |
| `DATABASE_CA_CERT` | Site, worker, migrations, operator command | Not needed for Supabase. For another provider whose certificate Node doesn't know: the public certificate it is signed with |
| `TEST_DATABASE_URL` | Tests | A different database, which tests empty |
| `PUBLIC_URL` | Site, worker, operator command | The site's public address, without a slash at the end |
| `VISITOR_SALT` | Site | Any long random text. Lets us limit practice stores per visitor and keep only a hash of their address. If it is missing the limit still works, but less strictly |

## Deploy it

Keep the site, database and worker near each other. Every delivery needs several database round trips.

1. **Supabase** hosts PostgreSQL. Disable the unused Data API and run the migrations with the session connection.
2. **Vercel** builds the site. Set `DATABASE_URL`, `PUBLIC_URL` and `VISITOR_SALT` and select a region near the database.
3. **Railway** runs the long-lived worker from the root `Dockerfile`. Set `DATABASE_URL_DIRECT` and `PUBLIC_URL`. Use `node scripts/migrate.mjs` as the pre-deploy command and allow 15 seconds for in-flight requests to drain. Check that the worker plan will stay active throughout evaluation.

The site says "Deliveries are paused on our side" until the worker is running.

### Monitoring and updates

The worker sends alerts, so a separate uptime monitor needs to watch it. Check [the health endpoint](https://backstop-webhooks.vercel.app/api/health) every minute. It returns 200 if the worker checked in within 60 seconds and 503 if the heartbeat is stale or the database can’t be reached.

Before a deployment push, check which revisions Vercel and Railway are serving and compare the entries in `schema_migrations` with the [migration files](migrations/). Verify a recovery point and apply pending migrations with `npm run migrate`. Railway runs migrations before the worker starts, but the site can deploy first. A worker running against an older schema can fail to record a successful delivery and retry it when the lease expires.

## Use it for a real store

The operator CLI is the only way to add an external receiving app or alert address. Use trusted public HTTPS hosts and restrict access to private networks at worker egress. Keep command history and output private. Store the app signing secret when it is issued.

```
npm run operator -- workspace "Riya's store"
npm run operator -- app <workspace> "Orders app" https://... --customers-notice
npm run operator -- source <workspace> stripe "Stripe" --secret whsec_...
npm run operator -- alerts <workspace> https://hooks.slack.com/...
npm run operator -- list                                          # the workspaces and their ids, never their links
npm run operator -- list <workspace>                              # the ids the next four need
npm run operator -- app-url <workspace> <app> https://...         # the app moved; what waits goes there
npm run operator -- source-secret <workspace> <source> --secret whsec_...
npm run operator -- backfill <workspace> <app>                    # events that arrived before any app, oldest first
npm run operator -- remove-app <workspace> <app>                  # gone for good: says what would happen, --yes does it
npm run operator -- link <workspace>                              # somebody lost the link: shows it, changes nothing
npm run operator -- new-link <workspace>                          # the link got out: the old one stops working at once
```

`<workspace>` accepts the workspace ID or the last part of its private link. Prefer the ID. `remove-app` first reports pending work and refuses removal during an active send. Confirming removal is irreversible.

## Limits on practice stores

Public practice stores share a storage and memory budget. Operator workspaces are exempt from these practice limits.

| Limit | What you see |
|---|---|
| 5,000 events or 5 MiB a store | "This practice store is full." Press "Start over" |
| 30 stores in 24 hours from one internet connection (one IPv4 address, or one IPv6 /64) | A message to go back to one of yours. People in the same office share the 30 |
| 100 stores in 10 minutes, from everyone | A message to try again in a few minutes |
| 50 MiB in all the stores opened from one connection | New events there are refused until you press "Start over" in one of them |
| 50,000 events or 300 MiB reserved across practice stores | Each event reserves an extra 4 KiB for storage overhead. Above 40,000 events or 240 MiB, hourly cleanup removes stores idle for more than a day. At capacity, new events receive 429. |
| 7 days since the last visit | The store is removed |
| 1,500 repeated tries a store, from "Send again" and "Try now" | Those buttons say so, until you press "Start over" |
| "100 in 10 seconds" once every 30 seconds for each store | How many seconds to wait |
| 64 MiB of practice events being sent at once | Large practice events may wait a few seconds for their turn when several visitors send them together. Nothing is lost, and ordinary ones aren't held up |

## Known problems

### What the record proves

- Backstop can account only for requests that reach it. It returns 415 for compressed bodies and 413 above 4 MiB. A request rejected by the host never appears here. Now lists recent signature and compression refusals for 24 hours.
- If the database is unavailable, intake returns 503 when it can respond. [Stripe](https://docs.stripe.com/webhooks#automatic-retries) and [Shopify](https://shopify.dev/docs/apps/build/webhooks/troubleshoot) retry within limited windows. [GitHub](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries) requires redelivery. A worker that observed a database outage can report a possible gap after reconnecting.
- A 2xx response means the app accepted the request. If it lost an order afterwards, investigate before sending that copy again. Bulk sends cover up to 1,000 unresolved rejections, oldest first. The timeline retains up to 2 KiB of each response. Download the original incoming body for the exact bytes.
- Each active app receives every new event. A new app gets no historical copies. `backfill` covers only events that arrived before any app was connected.
- The follow-up list reads customers from Stripe payments and completed checkouts and from Shopify orders. It counts unidentifiable late events separately. It shows up to 100 rows. Copying a list above 10,000 people or 4 MiB of JSON returns an error instead of a partial list.

### Receiving an event safely

- Delivery is at least once and order can change. Verify the Standard Webhooks signature over the ID, timestamp and raw body. Store `webhook-id` under a unique constraint in the transaction that accepts the work. Answer within ten seconds. A timeout can cause another attempt even when the first succeeded.
- Backstop signs each try with the app’s secret. It does not forward the sender’s signature. A Custom body can resemble a Stripe payment. Check `backstop-source` before interpreting the type. Forwarded headers, including `backstop-type`, are outside the signature. See [the practice verifier](lib/practice/signature.ts).
- For Custom requests, repeat an `Idempotency-Key` only with identical bytes. Reuse with changed bytes returns 409. Each unkeyed post can create a new event. Shopify and GitHub sign the body, so possession of a genuine signed request poses a replay risk if the delivery ID changes.

### Access and operations

- The private `/w/` address grants access to events and resend controls. Alerts use `/open/<workspace-id>`, which requires a remembered browser or the private link. A browser remembers a store for 180 days, renewed on visits. On a shared device, choose **Forget what was opened here** and clear private links from history.
- Real signing secrets are hidden in Connect. The operator can retrieve a lost workspace link or replace a compromised one. Replacement cannot revoke previously copied data or receiving addresses. Keep the unsigned Custom address private.
- A 5xx or timeout normally gets 30 minutes to recover before an overdue alert. Repeated refusals such as 401 prompt earlier attention. A 422 stops the affected copy for review. A hold lasting at least five minutes can generate a summary after recovery.
- Operator workspaces have no automatic expiry. Monitor database growth. Search can scan the whole workspace. Practice cleanup can contend with an active delivery and retry on a later hourly pass. See the [design reviews](docs/design/reviews/) for trade-offs.

### Verification history

- On 28 December the [live practice test](docs/LIVE-TESTS.md) passed. Orders recovered automatically after a 20-second outage while Analytics kept receiving events. In a separate burst, Backstop saved all 100 events sent in 10 seconds, grouped the 100 rejections into one alert and delivered all 100 on replay. The test also checked 401 recovery, forged, repeated and compressed requests, and access from an alert. On 24 December an earlier version held 100 events through a real 20-minute outage and delivered them within 27 seconds of the app's return.
- Only on a test machine: a whole day at a made-up store, with an app's server and our worker switched off in turn (all 162 events reached both apps), the database stopped in the middle of traffic (nothing lost), 100 events at the same moment (all saved), and the worker's memory with the practice space full of 4 MB events (390 MB of the 1 GB it has).
- In a real browser, but by hand and not in the tests: the header from 320 px up, going offline, typing dates, the Events list refreshing by itself, the keyboard focus after each button, and names of 300 letters or written from right to left.
- Not yet: a real Stripe, Shopify or GitHub account, and a real phone. Phone layouts were checked in a phone-sized window.

## Assumptions

- The 20-minute outage in the brief is a short one, which should heal without her.
- "Failing" can mean two things, and they need different answers: the app is down, so we keep trying; or the app read the event and said no, so we stop and ask.
- Email is a practical grouping key, but shared inboxes can join different people. Without email, the list uses the sender and order number, then individual events. Check the list before contacting anyone.

## Documents

- [PRODUCT.md](PRODUCT.md): the problem, the choices, what was left out
- [ARCHITECTURE.md](ARCHITECTURE.md): how an event travels and what happens when things fail
- [Design specification](docs/design/backstop.md), its [reviews](docs/design/reviews/) and the [simulation](docs/design/simulation/) behind the delivery rules
- Research: [short version](docs/research/findings.md), [full report](docs/research/full-report.md)
- [How AI was used](ai/PROMPTS.md)
