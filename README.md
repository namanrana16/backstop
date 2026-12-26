# Backstop

Takes webhooks from Stripe, Shopify and GitHub, saves each one before saying "received", delivers a copy to each of your apps, and holds events safely while an app is down. When something goes wrong it says so in one sentence, and lists the customers to follow up.

- **Live:** https://backstop-webhooks.vercel.app
- **Video:** _not recorded yet_
- **Hours spent:** _to fill in_

No login. "Open a practice store" makes a private one with made-up customers and two pretend apps.

## Try it in two minutes

1. Open a practice store, then **Practice**, then **Simulate an outage**. Orders app goes down for 20 seconds while 8 events arrive. Watch it hold, come back and catch up with no clicks. Analytics app carries on.
2. Set Orders app to **Turning events down (422)** and send something. Set it back to **Working** and press **Send it again**.
3. Fixed an order by hand instead? **I've handled this** takes it off the list. **Send again** undoes that.
4. Search **Events** for a customer's name and open one to see every try and every answer. Or pick one app, **Needs you** and the time of the outage, and send just those again.

To use your own script: **Practice**, then **Use your own script**, gives an address that takes any JSON. This sends 100 events to it in 10 seconds and checks that every accepted one was saved:

```
node scripts/load.mjs <that address>             # or add --at-once
```

`npm run live` checks the deployed site with 5 requests, and `npm run live -- full` plays the whole story in one practice store. [What they check, and what they cost on the free plans](docs/LIVE-TESTS.md).

## Run it on your computer

Needs Node 22.12 to 24, Git, and two empty Postgres 15+ databases. We use two free Supabase projects.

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
| `DATABASE_CA_CERT` | Site, worker, migrations, operator command | Not needed for Supabase. For another provider whose certificate Node doesn't know: the public certificate it is signed with |
| `TEST_DATABASE_URL` | Tests | A different database, which tests empty |
| `PUBLIC_URL` | Site, worker, operator command | The site's public address, without a slash at the end |
| `VISITOR_SALT` | Site | Any long random text. Lets us limit practice stores per visitor and keep only a hash of their address. If it is missing the limit still works, but less strictly |

## Deploy it

Keep the three in the same part of the world: every delivery makes several trips to the database.

1. **Supabase:** create the project. Turn off the Data API, which we don't use. Row security is on for every table as a second lock.
2. **Vercel:** import the repo. Set `DATABASE_URL`, `PUBLIC_URL` and `VISITOR_SALT`, and set the function region near the database.
3. **Railway** (its trial is a one-time $5 that expires after 30 days; after that, move the project to the Free or Hobby plan or deliveries stop): a new service from the same repo. It builds the `Dockerfile`. Set the pre-deploy command to `node scripts/migrate.mjs`, which creates and updates the tables, the draining time to 15 seconds so that a deploy lets running requests finish, and `DATABASE_URL_DIRECT` and `PUBLIC_URL`.

The site says "Deliveries are paused on our side" until the worker is running.

### Have something watch the worker

The worker sends the alerts, so it can't tell anyone that it died itself. `GET /api/health` answers **200** while the worker was heard from in the last 60 seconds, and **503** when it wasn't or the database can't be reached. It needs no login and says nothing else.

Point a free uptime monitor at `https://<your site>/api/health`, once every minute or every five, and have it write to you after two failures in a row. A single one may be a deploy.

### Updating it

**Run `npm run migrate` before you push.** The site and the worker deploy separately, and either can be first. The version that is running keeps working on a database that has the new migrations. The other way round doesn't work: a new version on an old database can fail to open pages, and can send an app the same event every 30 seconds because it can't write down the answer. Railway also runs the migrations before it starts the worker, but the site may be live before that.

The tests, types and build run on GitHub for every push: [.github/workflows/test.yml](.github/workflows/test.yml). They use a database made for that run, and no secrets.

## Use it for a real store

Only whoever runs Backstop can point it at an address, so visitors can't make the server call other people's.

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

`<workspace>` is its id or the last part of its link.

## Limits on practice stores

The live site runs on free hosting and anyone can use it, so practice stores have limits that keep the load manageable. They are a choice, not a fault. An operator's workspace has none of them.

| Limit | What you see |
|---|---|
| 5,000 events or 5 MB a store | "This practice store is full." Press "Start over" |
| 30 stores in 24 hours from one internet connection (one IPv4 address, or one IPv6 /64) | A message to go back to one of yours. People in the same office share the 30 |
| 100 stores in 10 minutes, from everyone | A message to try again in a few minutes |
| 50 MB in all the stores opened from one connection | New events there are refused until you press "Start over" in one of them |
| 300 MB in all practice stores together | New practice events are refused until space is freed. Six visitors who set out to could fill it. So once an hour, while it is over 240 MB, stores that nobody has visited for a day are removed |
| 7 days since the last visit | The store is removed |
| 1,500 repeated tries a store, from "Send again" and "Try now" | Those buttons say so, until you press "Start over" |
| "100 in 10 seconds" once every 30 seconds for each store | How many seconds to wait |
| 64 MB of practice events being sent at once | Large practice events may wait a few seconds for their turn when several visitors send them together. Nothing is lost, and ordinary ones aren't held up |

## Known problems

**What it can't know or do**

- Backstop can only account for events that reached it. Fetching missed ones from Stripe, Shopify and GitHub is the first thing to build next.
- **Compressed bodies are refused with 415.** Stripe, Shopify and GitHub never send them. A script of your own might, and has to send the body as it is.
- Bodies over 4 MB are refused, and Riya is told. Over about 4.5 MB the host refuses them first and we never know. GitHub can send up to 25 MB and doesn't retry.
- **If an app answered 200 and then lost the orders, each event must be sent again by itself.** Only events an app turned down can be sent again together, up to 1,000 at a time for a stretch of time. Backstop knows the app said yes, not what it lost. [Section 5.6 of the design](docs/design/backstop.md#56-when-an-app-accepted-events-and-then-lost-them) has the way to do it properly: the app says what it is missing, and those go out at a pace it can take.
- **A new app gets events from then on, not old ones.** `backfill` covers only events that arrived before there was any app.
- Every app gets every event. An app that answers 422 to a whole type of event will keep asking for Riya.
- The follow-up list reads customers from two Stripe events (`payment_intent.succeeded` and `checkout.session.completed`) and Shopify's `orders/*`. An event with a name or an order number but no email is listed by those. Any other late event is only counted.

**What an app's developer should know**

- **Decide by `backstop-source` who an event is from, before reading the type in the body.** The address for Custom events needs no signature. Whoever has it can send a body that looks like a Stripe payment, and it reaches the app under our signature, which only proves that it came through Backstop. We set `backstop-source` from the address the event came to, so there it says `custom`.
- Delivery is at least once and in no fixed order. An app can receive the same event twice and should remember `webhook-id`.
- An app that takes longer than 10 seconds but does its work anyway will get events again. While it is on hold, one event goes out about once a minute, each waiting one in turn. Answer first, then do the slow part.
- **The sender's signature isn't passed on. Requests are signed by us**, so a handler written for Stripe, Shopify or GitHub has to check ours instead. `Content-Type`, `X-Shopify-Topic`, `X-Shopify-Shop-Domain`, `X-Shopify-API-Version` and `X-GitHub-Event` do come through, and `backstop-type` says what happened for every sender. **Our signature covers the id, the time and the body, and none of those headers.** Where the body says what happened, as Stripe's does, read it there. Shopify and GitHub leave it out of the body, so there a header is all there is. Connect lists every header, and [signature.ts](lib/practice/signature.ts) is a signature check to copy.

**Security**

- **Anyone with a workspace's link can see its events and send them again.** It never shows a signing secret, except in a practice store, where they are made up. The secret your app checks our signature with is printed once, when the operator adds the app. If you lose it, remove the app and add it again. There are no accounts, because the brief leaves them out.
- **Alerts don't carry the link.** Theirs ends in `/open/` and holds no key: a device that has opened the workspace before goes straight there, and any other asks for the link once. Slack and other apps on a phone may use a browser of their own, which asks once too. The device remembers in a cookie that no script can read, for 180 days, and "Forget what was opened here" on the front page removes it: use that on a computer you share. If the link is lost, `list` and `link` find it. If it gets out, `new-link` replaces it, and every device has to be given the new one. It can't take back what was read before: the events and the receiving addresses. The address for Custom events needs no signature, and none of these can be changed yet.
- Shopify and GitHub sign only the body. Someone who captured a genuine request could send it again under another id, and it would count as a new event. Stripe signs the time as well, so there it stops working after 5 minutes.

**Running it**

- **Adding an app or a sender needs the command line.** If visitors could enter an address, they could make our server call any address on its network. Evaluators can use the practice apps, or send from their own script.
- **If the worker dies, Riya gets no message about it.** It sends the alerts itself. The site shows "Deliveries are paused on our side" after 20 seconds, but only to someone who looks. Events are still saved, and go out when it is back. Railway restarts it, on the trial at most 10 times. `/api/health` is there so that a monitor outside can tell whoever runs it.
- **While an app doesn't answer, or answers 5xx, no message is sent for the first 30 minutes.** It usually heals by itself. An app that answers 401, 402, 403, 404, 405, 410, 421 or a redirect twice in a row is set up wrong, or its host is answering for it, and that is told at once. If it was on hold for 5 minutes or more, one message afterwards says how many events waited and how many customers were affected. Now lists them for a week.
- **While Backstop's own database is down, senders hear 503.** Stripe tries again for up to 3 days, Shopify for about 4 hours. GitHub doesn't, and it lets you resend for 3 days. If it lasted over a minute, Now says afterwards from when to when. That is what the worker saw: nothing can be written during the outage itself, there is no note if the worker was off as well, and one that was restarted in the middle only knows the rest.
- `remove-app` refuses while something is being sent to the app. For a busy one, run it again, or switch the app off first. It can't be undone by a command. Add the app again, as a new one. After an update, use it only once the site and the worker are both on the new version: the old one doesn't know that an app can be removed.
- If the database goes silent without closing its connections, senders hear 503 after 15 seconds and the worker recovers by itself.
- An operator's workspace is never cleaned up.
- In a workspace with thousands of events, search reads them all.
- Smaller things we know of are in [review 11](docs/design/reviews/11-end-to-end.md), and what became of each in [review 12](docs/design/reviews/12-remediation.md), [review 13](docs/design/reviews/13-against-the-brief.md) and [review 14](docs/design/reviews/14-release-gate.md).
- The hourly cleanup of old practice stores can collide with a delivery to one of them. It then waits another hour.

**Checked, and not checked**

- On the live site: 100 events in 10 seconds, a real 20-minute outage, and turning down 100 events and sending them again. That was before the changes described in [review 07](docs/design/reviews/07-safety-net.md) to [review 14](docs/design/reviews/14-release-gate.md).
- Only on a test machine: a whole day at a made-up store, with an app's server and our worker switched off in turn (all 162 events reached both apps), the database stopped in the middle of traffic (nothing lost), 100 events at the same moment (all saved), and the worker's memory with the practice space full of 4 MB events (390 MB of the 1 GB it has).
- In a real browser, but by hand and not in the tests: the header from 320 px up, going offline, typing dates, the Events list refreshing by itself, the keyboard focus after each button, and names of 300 letters or written from right to left.
- Not yet: a real Stripe, Shopify or GitHub account, and a real phone. Phone layouts were checked in a phone-sized window.

## Assumptions

- The 20-minute outage in the brief is a short one, which should heal without her.
- "Failing" can mean two things, and they need different answers: the app is down, so we keep trying; or the app read the event and said no, so we stop and ask.
- One person per email address.

## Documents

- [PRODUCT.md](PRODUCT.md): the problem, the choices, what was left out
- [ARCHITECTURE.md](ARCHITECTURE.md): how an event travels and what happens when things fail
- [Design specification](docs/design/backstop.md), its [reviews](docs/design/reviews/) and the [simulation](docs/design/simulation/) behind the delivery rules
- Research: [short version](docs/research/findings.md), [full report](docs/research/full-report.md)
- [How AI was used](ai/PROMPTS.md)
