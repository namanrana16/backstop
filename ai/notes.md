# Rough notes

Raw material for PROMPTS.md. One line when it happens. Don't tidy.

## Prompts so far, word for word

**23 December 2026, claude.ai, first prompt of the project:**

> /deep-research I have pasted an assignment text. Go through that and build a plan for the assignment, explore the approaches that are achievable in 5 days of building and ideation. Explore all possible solutions based on current market solutions or an amalgamation of them , or your unique solution if you are able to some up with it.

**23 December 2026, claude.ai, second prompt:**

> use elephant goldfish models and spawn sonnet or haiku sub agents. go through the original assignment and get every pre requisite ready like the ai folder etc.

**23 December 2026, claude.ai, third prompt:**

> use the D drive instead of C

**23 December 2026, claude.ai, fourth prompt:**

> write everything to the project folder for now, the plan , the research doc etc.

**23 December 2026, claude.ai, fifth prompt:**

> the brief arrived today

**23 December 2026, claude.ai, sixth prompt, after having GPT Astra review the plan:**

> GPT astra has made some suggestions to the plan and updated the plan, Look into the modificatians and see if they are legit , be critical to your work and after matching them with the requirements from the assignment , write the Final implementation plan and setup all the tools for it.

## What happened in the planning session

Written by Claude as a log. Check it against the session before using any of it, and say who caught what: in this session the catches below were made by AI reviewers, not by Naman.

- The research report recommended a design. Claude found flaws while turning it into a spec: hashing the body to spot repeats would merge two real events, and a forged request could block a real one. The list is in `docs/research/findings.md`.
- Claude's own first spec was then reviewed by three Sonnet agents that had seen nothing but the files. They reported 12 blockers. It was about 26 hours of work for a 10 to 12 hour brief. A free Neon database kept awake by the worker would run out of hours in about 17 days. The home screen would have said "all delivered" while an event was failing.
- Instead of patching each finding, Claude replaced the retry rules with one idea: blame the app until there is evidence against the event. Findings and answers: `docs/design/reviews/`.
- A fourth agent ran the rules on a real Postgres instead of reading them, and found two blockers the readers had missed: a lane that could stay on hold for ever, and good events being given up on. Claude overruled its advice on the fix after measuring both options. The table is in `docs/design/reviews/00-responses.md`.
- **Naman had a second model, GPT Astra, review the plan.** It rewrote the delivery rules. Claude ran both sets of rules on the same simulator. Astra was right that strikes were a mistake and that "send again" had almost nothing to act on, which Claude and four reviews had missed. Astra was wrong to stop on 404: in a 20-minute outage where the host answers 404, all 40 events would have needed manual recovery. The final rules take the best of both. See `docs/design/reviews/05-astra-plan.md`.
- Agents used: Sonnet for the export script and the reviews, Haiku for the requirements list, Opus 5.6 for the spec and decisions.

## The build, evening of 23 December

**Seventh prompt:** "the plan looks good , you can start the implementation using elephant goldfish model. You can also use Astra for any heavy complex tasks , I have connected the MCP for Chat GPT Codex."

- No Codex or ChatGPT tool was reachable from this chat, so Astra wrote none of the code.
- **Tests and engine were written apart.** A Sonnet agent wrote the engine's tests from the spec alone and was forbidden to open the engine. Claude (Opus 5.6) wrote the engine without seeing the tests. First run: 217 of 219 passed, and both failures were bugs in the code.
- Another Sonnet agent wrote the sender integrations. It noticed that cutting long ids at 300 characters could merge two different events, which Claude's spec had asked for.
- **A cold code review** (Sonnet) broke the code on purpose in 28 places. The tests caught 24. It also reproduced a crash: losing the database in the middle of a transaction ended the worker. And it caught Claude breaking its own rule: the progress of "Sending 100" was a guess from the clock, not a count.
- **A first-time user** (Haiku, told only "you are Riya") got everything done with a mouse and on a phone, but not with a keyboard: buttons lost focus after each press. It also said that "Fix the cause" is useless without the cause. The page now shows the app's own reason.
- What changed on screen from the first version (screenshots in `docs/screens/`): "down from 20:29 to 20:29" became "down for 20 seconds"; "3 customers still need help" became "are still waiting", because it contradicted "you don't need to do anything"; a second "Try now" button went; the events list got column headings.
- A load script that reported success when every event had been refused. Found by accident, by pointing it at the wrong address.
- **A real 20-minute outage**, on the build machine, no browser open: Orders app answered 503 from 20:59:42 to 21:19:44 while 40 events arrived. Analytics app got all 40 as they came. Orders app got all 40 within 42 seconds of coming back, with no clicks. No message was sent, on purpose: the first one goes out after 30 minutes.

## The night of 24 December: Astra, then Claude

**Eighth prompt:** "astra has started the build and made some changes. resume the work from that. Try to continue the deployment as well using the services mentioned in the plan." **Ninth:** "Continue, using Vercel, Supabase, and Railway". **Tenth:** "Also create a github repo and make a branch named dev-1 and work on that".

- **Astra tested Claude's build like a user and a database, and found what Claude's own reviews had missed.** The worst: pressing "Send it again" on an app that was still refusing sent Riya an all-clear. The page also stopped refreshing for good after one failed request. Report: `docs/design/reviews/06-functional-qa.md`.
- Astra then fixed them, with 33 new tests. Claude read every change and kept nearly all of it.
- **Claude found four faults in Astra's fixes by running them.**
  - Saving took a shared lock across several trips to the database. With the database 40 ms away, 24 of 100 simultaneous events were refused. Claude's earlier version refused 8, so it was wrong too, and testing on one machine had hidden it. Now the whole save is one call: none refused, and 0.36 s instead of 6.5.
  - After a long outage the page could wait six minutes before asking again. Now about 10 seconds at most.
  - Payloads were shown as one long line, to protect long numbers. Now they are laid out and the numbers are still exact.
  - A refused extra copy turned the headline red with no way to clear it.
- Claude's first version of that layout code was so slow on 4 MB that the tests hung. The test for it was the only reason anyone noticed.

### Live, 24 December, 03:25 to 04:10

Site on Vercel, database on Supabase, worker on Railway, all in Singapore. Naman made the accounts and entered the database addresses; Claude did the rest through the connectors. Checked in a real browser, with the counts read from the database:

- 100 events in 10 s: 100 saved, both apps had each one within 2.2 s.
- Orders app turned down 100, then was fixed. One sent again, then "Send all 99" double-clicked: each resent once, Analytics app got nothing extra, one message and one all-clear.
- **A real 20-minute outage with the tab closed.** 100 events held. The worker was redeployed in the middle of it. Orders app came back at 03:52:08; all 100 were delivered within 27 s, each once. Analytics app had its 100 within 2.4 s of their arrival. To end on time without a browser, the pretend app's recovery time was set in the database.
- "Simulate an outage" healed with no clicks. A 401 was on the page about 6 s after the event arrived.
- First deploy failed: the database address had been saved empty. The worker said so in one line.
- **Not checked live:** 100 at exactly the same moment, a phone, a real Stripe, Shopify or GitHub account.

## 26 December: the second pass and the way back

- Claude shipped alerts without a link and presented it as a fair price. It had missed that losing the link meant losing the store. Naman questioned the trade-off, which led to the safe "Open this store" link.
- Astra's second pass would have cut the live site off from its database: it checked the certificate without Supabase's authority. A cold review caught it before release. See `docs/design/reviews/16-pass-2.md`.
- Searching with "Needs you" chosen said "No event matches" about an event that existed and was accepted. A tester agent found it, not the tests. See `docs/design/reviews/15-last-gaps.md`.
- An idle worker was using about 3 GB of Supabase's 5 GB a month. It now uses about 0.7 GB. Found after Naman asked for tests that spare the free plans.

## Earlier open questions

Both items below were answered in [PROMPTS.md](PROMPTS.md). The original notes follow.

- A decision you made **against** the AI's suggestion. A strong candidate: you didn't accept Claude's plan and brought in a second model to challenge it. Write why in your own words. A decision about the product itself would be stronger still.
- A prompt that failed and how you rewrote it. None yet.
