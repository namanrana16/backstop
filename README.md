# Backstop

Takes webhooks from Stripe, Shopify and GitHub, saves each one before saying "received", delivers a copy to each of your apps, and holds events safely while an app is down. When something goes wrong it says so in one sentence, and lists the customers to follow up.

- **Live:** https://backstop-webhooks.vercel.app
- **Video:** _not recorded yet_
- **Hours spent:** _to fill in_

No login. "Open a practice store" makes a private one with made-up customers and two pretend apps.

## Try it in two minutes

1. Open a practice store, then **Practice**, then **Simulate an outage**. Orders app goes down for 20 seconds while 8 events arrive. Watch it hold, come back and catch up with no clicks. Analytics app carries on.
2. Set Orders app to **Turning events down (422)** and send something. Set it back to **Working** and press **Send it again**.
3. Search **Events** for a customer's name and open one to see every try and every answer.

To use your own script: **Practice**, then **Use your own script**, gives an address that takes any JSON. This sends 100 events to it in 10 seconds and checks that every accepted one was saved:

```
node scripts/load.mjs <that address>             # or add --at-once
```

## Run it on your computer

Needs Node 22.12 or newer, Git, and two empty Postgres 15+ databases. We use two free Supabase projects.

```
node scripts/setup.mjs     # packages, .env.local, checks
                           # now fill in .env.local
npm run migrate            # tables in the live database
npm run migrate -- --test  # tables in the test database
npm run dev                # the site, on localhost:3000
npm run worker:dev         # deliveries, in a second terminal
npm test                   # wipes the test database
```

`npm run doctor` says what is missing.

### Environment variables

| Name | Used by | Meaning |
|---|---|---|
| `DATABASE_URL` | Site | Postgres. On Supabase, the transaction pooler, port 6543 |
| `DATABASE_URL_DIRECT` | Worker, migrations, operator command | The same database. On Supabase, the session pooler, port 5432 |
| `TEST_DATABASE_URL` | Tests | A different database, which tests empty |
| `PUBLIC_URL` | Site, worker | The site's public address, without a slash at the end |
| `VISITOR_SALT` | Site | Any long random text. Lets us limit practice stores per visitor and keep only a hash of their address. If it is missing the limit still works, but less strictly |

## Deploy it

Keep the three in the same part of the world: every delivery makes several trips to the database.

1. **Supabase:** create the project. Turn off the Data API, which we don't use. Row security is on for every table as a second lock.
2. **Vercel:** import the repo. Set `DATABASE_URL`, `PUBLIC_URL` and `VISITOR_SALT`, and set the function region near the database.
3. **Railway:** a new service from the same repo. It builds the `Dockerfile`. Set the pre-deploy command to `node scripts/migrate.mjs`, which creates and updates the tables, the draining time to 15 seconds so that a deploy lets running requests finish, and `DATABASE_URL_DIRECT` and `PUBLIC_URL`.

The site says "Deliveries are paused on our side" until the worker is running.

## Use it for a real store

Only whoever runs Backstop can point it at an address, so visitors can't make the server call other people's.

```
npm run operator -- workspace "Riya's store"
npm run operator -- app <workspace> "Orders app" https://... --customers-notice
npm run operator -- source <workspace> stripe "Stripe" --secret whsec_...
npm run operator -- alerts <workspace> https://hooks.slack.com/...
npm run operator -- list <workspace>                              # the ids the next three need
npm run operator -- app-url <workspace> <app> https://...         # the app moved; what waits goes there
npm run operator -- source-secret <workspace> <source> --secret whsec_...
npm run operator -- backfill <workspace> <app>                    # events that arrived before any app
```

## Limits on practice stores

The live site runs on free hosting and anyone can use it, so practice stores have limits that keep the load manageable. They are a choice, not a fault. An operator's workspace has none of them.

| Limit | What you see |
|---|---|
| 5,000 events or 5 MB a store | "This practice store is full." Press "Start over" |
| 10 stores in 24 hours from one internet connection | A message to go back to one of yours. People in the same office share the 10 |
| 100 stores in 10 minutes, from everyone | A message to try again in a few minutes |
| 50 MB in all the stores opened from one connection | New events there are refused until you press "Start over" in one of them |
| 300 MB in all practice stores together | New practice events are refused until space is freed |
| 64 MB of practice events being sent at once | Large practice events may wait a few seconds for their turn when several visitors send them together. Nothing is lost, and ordinary ones aren't held up |

## Known problems

- Backstop can only account for events that reached it. Fetching missed ones from Stripe, Shopify and GitHub is the first thing to build next.
- Bodies over 4 MB are refused, and Riya is told. Over about 4.5 MB the host refuses them first and we never know. GitHub can send up to 25 MB and doesn't retry.
- Delivery is at least once and in no fixed order. An app can receive the same event twice and should remember `webhook-id`.
- Every app gets every event. An app that answers 422 to a whole type of event will keep asking for Riya.
- Anyone with a workspace's address can see everything in it.
- The connection to the database is encrypted, but the server's certificate isn't checked, because Supabase signs its own.
- In a workspace with thousands of events, search reads them all.
- An operator's workspace is never cleaned up.

## Assumptions

- The 20-minute outage in the brief is a short one, which should heal without her.
- "Failing" can mean two things, and they need different answers: the app is down, so we keep trying; or the app read the event and said no, so we stop and ask.
- One person per email address.

## Documents

- [PRODUCT.md](PRODUCT.md): the problem, the choices, what was left out
- [ARCHITECTURE.md](ARCHITECTURE.md): how an event travels and what happens when things fail
- [Design specification](docs/design/backstop.md), its [reviews](docs/design/reviews/) and the [simulation](docs/design/simulation/) behind the delivery rules
- [Final plan](docs/PLAN.md)
- Research: [short version](docs/research/findings.md), [full report](docs/research/full-report.md)
- [How AI was used](ai/PROMPTS.md)
