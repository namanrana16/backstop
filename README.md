# Backstop

Webhooks from Stripe, Shopify and GitHub, saved before they are acknowledged, delivered to each of your apps, and held safely while an app is down.

**Status: design and tools are ready. There is no application code yet.**

- Live: _not deployed yet_
- Video: _not recorded yet_
- Hours spent: _to fill in_

## Setup

Needs Node 22.12 or newer, Git, and two empty Postgres 15+ databases (we use two free Supabase projects).

```
node scripts/setup.mjs     # packages, .env.local, checks
npm run migrate            # live database
npm run migrate -- --test  # test database
npm run dev                # the site
npm run worker:dev         # deliveries, in a second terminal
npm test
```

_The site and the worker don't exist yet. Try this from a clean clone before submitting._

## Environment variables

| Name | Used by | Meaning |
|---|---|---|
| `DATABASE_URL` | Web app | Postgres, transaction pooler |
| `DATABASE_URL_DIRECT` | Worker, migrations | Postgres, session pooler |
| `TEST_DATABASE_URL` | Tests | A separate database that tests may wipe |
| `PUBLIC_URL` | Web app, worker | Public address of the web app |

## Known problems

_Be honest here. Start with these if they are still true:_

- Bodies over 4 MB are refused. GitHub can send up to 25 MB and doesn't retry, so a very large push would be lost.
- Backstop can only account for events that reached it.
- Delivery is at least once and unordered. An app can receive the same event twice.

## Assumptions

_The brief asks for these where something was unclear._

## Documents

- [PRODUCT.md](PRODUCT.md): the problem, the choices, what was left out
- [ARCHITECTURE.md](ARCHITECTURE.md): how an event travels and what happens when things fail
- [Final plan](docs/PLAN.md) and [submission checklist](docs/SUBMIT.md)
- Research: [short version](docs/research/findings.md), [full report](docs/research/full-report.md)
- [Design specification](docs/design/backstop.md) and its [reviews](docs/design/reviews/)
- [How AI was used](ai/PROMPTS.md)
