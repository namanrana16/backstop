# Review 05: the plan rewritten by GPT Astra

On 23 December 2026 Naman had a second model, GPT Astra, review and rewrite Claude's plan ([PLAN.astra.md](../../PLAN.astra.md)). This is Claude's review of that rewrite, and of its own earlier work, checked against the brief, against outside sources and by running both sets of delivery rules on the same simulator.

**Verdict: mostly right, and adopted.** 14 changes accepted, 6 accepted with corrections, 4 rejected. The final design is draft 4 of [the spec](../backstop.md).

## What Claude's draft 3 got wrong

| Fault | Why it matters |
|---|---|
| **"Send again" had almost nothing to act on.** An event only reached "needs you" after 3 to 6 strikes while the app accepted others. A tester who switched an app to failing would only ever see automatic recovery | The brief asks to "get missed events back, whether it's one or hundreds" and tests for it. This was close to untestable. Four reviews missed it |
| **Strikes gave up on good events** in a crash loop with a backlog, 27 of 40. Claude measured that and called it an acceptable trade | It was a false choice. Never giving up on a temporary failure avoids it completely |
| **The practice clock** touched every wait, every label and every test, and visitors had to learn it | A real 20-second outage shows the same thing with none of that |
| **Incidents only existed if a lane was held.** One isolated failure, or a single rejected order, belonged to no incident and so appeared in no customer report | The customer who writes in may be exactly that one |
| **Money totals** needed careful rules to avoid double counting and answered a question Riya didn't ask | Cost with little value |
| **"No product we reviewed leads with customers"** was too strong | Hookdeck can show payload fields, such as an email, as columns in its event list ([docs](https://hookdeck.com/docs/events)) |
| **13.25 hours** left out setup, adding a real app and outgoing alerts | The honest total was about 15.5 |

## Every change, judged

### Accepted

| Change | Why |
|---|---|
| Decide by status code instead of strikes; never give up on 5xx, timeouts or connection failures | See the measurements below |
| 422 and similar go to "needs you" at once | Makes one-by-one and bulk recovery real and testable |
| Work out delayed events from the deliveries themselves; drop the incident tables | Two tables fewer, and isolated failures are included |
| A real 20-second outage instead of a practice clock | Simpler to build, explain and believe |
| No money totals | Cut, for the reason above |
| The extra becomes a follow-up list, not a count | The brief already asks how many customers were affected. A list to act on goes further |
| Say what a 2xx proves: the app accepted the request, not that the order was fulfilled | More honest, and it matters to a customer who is still waiting |
| Standard Webhooks for outgoing signatures | A published format with ready-made libraries. Our signature was accepted by the official one |
| Alert on anything undelivered for 30 minutes, whatever the reason | One rule replaces two |
| Practice alerts go through a real request to a built-in inbox | A tester can see "know when something needs her" without Slack |
| Fixed pace instead of a ramp | 5 at once is already gentle, and a hold ends on a single probe |
| Integration notes in a drawer instead of a Setup screen | One screen fewer |
| Shutdown grace on Railway | Its default is 0 seconds between "stop" and "kill" |
| Submit the Codex sessions too | Required by the brief once a second tool is used. The export script now does it |

### Accepted with corrections

| Change | Problem | Correction |
|---|---|---|
| "Other 4xx" goes to "needs you" | Includes 404 and 405, which a host often answers when no app is running behind it. In the simulation a 20-minute outage answering 404 left **all 40 events** needing manual recovery. That breaks "recover from short outages without doing anything" | 401, 403, 404, 405, 410 and 3xx blame the app: keep the event, retry, tell Riya |
| Three failures in a row hold the app | One bad event in a quiet shop holds a healthy app over and over: 48 holds in 4 hours, and good orders waited up to 295 s | A hold needs failures from at least two different events. Good orders then waited 0 s |
| Probes at 15 s, 30 s, 60 s, then 5 minutes | Recovery after a 20-minute outage took 33 s, and could take 5 minutes after a longer one | Every 10 s in the first minute, then 30 s, then 60 s. It took 3 s in the same run, and at worst about 65 s |
| Delayed means over 10 seconds | A healthy burst of 100, or one slow app, would fill the follow-up list with customers who had no problem | 60 seconds, or any failed attempt |
| Real destinations set through environment variables | Holds one app. The brief says two more services and a second app are coming | A small command that adds any number of apps and sources. Still operator only, so visitors can't make the server call arbitrary addresses |
| 12 hours | The same work as before plus alert delivery and an operator setup, in less time | 13 hours, with a cut list that reaches 11.5 |

### Rejected

| Change | Why |
|---|---|
| 1 MB limit on incoming bodies | GitHub sends up to [25 MB](https://docs.github.com/en/webhooks/webhook-events-and-payloads) and never retries, so every refusal is a lost event. Vercel's own limit is [4.5 MB](https://vercel.com/docs/functions/limitations). Ours stays at 4 MB |
| No resending of an event the app already accepted | "Accepted" doesn't prove the order was made, as this plan itself says. Riya must be able to send one accepted event again, after a warning |
| Pausing an app on 410 until someone restores it | Needs a paused state and two more buttons for a rare answer. Probing does the job |
| Cutting the outage button first | It's the quickest way for a tester to understand the product, and costs about 15 minutes. It's now cut last |

## Measured

Same simulator as [review 04](04-engine-simulation.md), on a real Postgres. "Astra" is its plan as written. "Final" is draft 4. Code: [policy.py](../simulation/policy.py). One run each, so treat differences of a few seconds as noise.

| Situation | Draft 3 (strikes) | Astra | Final |
|---|---|---|---|
| 503 for 20 minutes, 40 events: last delivery after return. Depends on where the return falls between probes, up to 60 s | 35 s | 33 s | 3 s |
| 503 for 20 minutes, 1 event | not run | 39 s | 67 s |
| **404 for 20 minutes, 40 events: delivered without help** | not run | **0 of 40** | **40 of 40** |
| 401 for an hour, 40 events: last delivery after the fix | 14 s | 26 s | 28 s |
| 503 for 24 hours, 40 events: last delivery after return | 52 s | 24 s | 59 s |
| **Crash loop of 10 minutes, 40 waiting: good events given up on in 6 h** | **27** | 0 | 0 |
| Crash loop of 2 minutes, 40 waiting, 3 h: delivered | 21 of 40 | 40 of 40 | 40 of 40 |
| **One event always 500, a good one every 5 minutes: longest wait for a good one** | 59 s | 59 s | **0 s** |
| The same, a good one every hour | 33 s | 295 s | **0 s** |
| 20-second practice outage: last delivery after return | not run | 2 s | 8 s |
| Worker killed during a probe | recovers | recovers | recovers |

Still not simulated: real network calls, alerts, the sentence and the follow-up list.

**What the final rules cost.** An event that always fails with 500 is retried every 5 minutes for ever. It never blocks others and shows as overdue after 30 minutes, but Riya has to notice that it's one event and not the app. If an app answers 400 or 422 to everything because of a bad deploy, every event lands in "needs you". Nothing is lost, and one press sends them all again.

## Last cold check of draft 4

A new reviewer read the brief, draft 4 and the plan with no other context. No blockers, 16 defects, all fixed. The ones worth remembering:

- Only events that had actually been tried would have been on the follow-up list. Most events in an outage wait behind the hold and never fail, so the customers of a short outage would have been missing.
- The lock on a lane (`for update`) also blocked saving new events for that app. One stuck lane could have stopped receiving for everybody. Confirmed on Postgres and changed to `for no key update`.
- Sending an old event again would have raised an overdue alarm at once.
- Slice 2 needed a workspace that no slice created before it.
- "Accepted within 4 s" was one lucky run, not a promise.
