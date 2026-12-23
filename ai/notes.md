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
- **A real 20-minute outage**, on the build machine, no browser open: Orders app answered 503 from 20:59:42 to 21:19:44 while 40 events arrived. Analytics app got all 40 as they came. Orders app got all 40 within 42 seconds of coming back, with no clicks. No message was sent, on purpose: the first one goes out after 30 minutes. Not yet repeated on the live hosts.

## Still needed from you

- A decision you made **against** the AI's suggestion. A strong candidate: you didn't accept Claude's plan and brought in a second model to challenge it. Write why in your own words. A decision about the product itself would be stronger still.
- A prompt that failed and how you rewrote it. None yet.
