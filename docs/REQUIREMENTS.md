# Requirements checklist: Riya's missing events

Traceable checklist for the take-home brief. Line numbers refer to the original brief (lines 1–115), which is not in this repo. Tick each box only when the item is verified.

## W. Scoring weights

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | W1 | Product thinking (25%): understands Riya's problem, sets clear priorities, can defend what was cut | 30 |
| [ ] | W2 | Design and craft (25%): beautiful, has a point of view, makes a stressful moment easy to handle | 31 |
| [ ] | W3 | System design (20%): accepted events are not lost; failures are handled on purpose | 32 |
| [ ] | W4 | AI skills (20%): clear direction, checks output, catches mistakes, raises quality | 33 |
| [ ] | W5 | Code quality (10%): readable; tests on the parts that would hurt most if broken | 34 |

## P. What Riya must be able to do

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | P1 | Trust that nothing goes missing, even when her own server is down | 18 |
| [ ] | P2 | Recover from short outages without doing anything | 19 |
| [ ] | P3 | Know when something needs her, because it could not fix itself | 20 |
| [ ] | P4 | See exactly what happened to any event: what arrived, where it went, what came back each time | 21 |
| [ ] | P5 | Get missed events back, whether one or hundreds | 22 |
| [ ] | P6 | Send the same event to more than one app, without one app's problems affecting another | 23 |
| [ ] | P7 | Try everything without setting up a server: a simple way to send sample events and to make the receiving app succeed, fail or respond slowly | 24 |
| [ ] | P8 | One unrequested addition that would matter most to Riya, with an explanation of how it was chosen | 25 |
| [ ] | P9 | Answer her three questions after an outage: which events were missed, how many customers are affected, how to get the events back | 13 |
| [ ] | P10 | Cope with senders that each behave differently when a delivery fails | 13 |
| [ ] | P11 | Room for two more services and a second app that needs the same events | 14 |

## C. Constraints, rules and allowed skips

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | C1 | Deadline: 5 days from the day the brief is received | 5 |
| [ ] | C2 | Effort about 10–12 hours; cut scope rather than go well past this | 6 |
| [ ] | C3 | Stack is your choice, on free tiers where possible | 7 |
| [ ] | C4 | Use any AI tools, as heavily as you like; save sessions from the first prompt | 2, 8 |
| [ ] | C5 | Design, build and deploy a product that solves the problem | 2 |
| [ ] | C6 | A smaller product that works end to end beats a large one that half works | 10 |
| [ ] | C7 | Explain anything left out, and why | 10 |
| [ ] | C8 | How it works is your choice; the deployed version must let Riya do P1–P6 | 17 |
| [ ] | C9 | Research is part of the work: how people handle this today, including existing products; form your own view of what they get wrong | 26 |
| [ ] | C10 | Allowed skips: billing, teams, roles, marketing site | 27 |
| [ ] | C11 | Token count, number of prompts and lines of code are not scored | 35 |
| [ ] | C12 | Work alone | 108 |
| [ ] | C13 | AI tools, open-source libraries and public docs are allowed | 108 |
| [ ] | C14 | Build the core yourself | 109 |
| [ ] | C15 | Do not put a new interface on an existing product that already solves this | 109 |
| [ ] | C16 | General queues, databases and job runners are allowed | 109 |
| [ ] | C17 | Learn from other products, but do not copy their design or branding | 110 |
| [ ] | C18 | Use only made-up data | 111 |
| [ ] | C19 | Your code stays yours; it is used only to assess the application | 112 |
| [ ] | C20 | Before choosing a host, check its limits on background jobs and scheduled work | 70 |
| [ ] | C21 | The web app and the delivery worker do not have to run in the same place | 70 |
| [ ] | C22 | If something is unclear, ask; if you cannot wait, make a sensible assumption and note it in the README | 115 |

## D. Design: marked down and rewarded

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | D1 | Marked down: an untouched component library or template with a default theme | 39 |
| [ ] | D2 | Marked down: purple gradients, glowing cards, emoji as icons, decoration with no purpose | 40 |
| [ ] | D3 | Marked down: vague copy such as "Supercharge your workflow" | 41 |
| [ ] | D4 | Marked down: charts, stats or buttons that are fake or do nothing | 42 |
| [ ] | D5 | Marked down: screens where everything has the same visual weight | 43 |
| [ ] | D6 | Rewarded: a look chosen on purpose, with type, colour, spacing and motion that suit this product | 45 |
| [ ] | D7 | Rewarded: screens that show the most important thing first | 46 |
| [ ] | D8 | Rewarded: plain, specific words, especially in errors and empty states | 47 |
| [ ] | D9 | Rewarded: real detail with messy data: long payloads, hundreds of events, nothing at all | 48 |
| [ ] | D10 | Rewarded: care on a phone, with a keyboard, and while things load | 49 |
| [ ] | D11 | Not AI slop: the result should be something you would be proud to put your name on, not the AI's average first pass | 36, 37 |
| [ ] | D12 | A stressful moment (an outage, a failed delivery) is easy to handle on screen | 31 |

## DOC. PRODUCT.md and ARCHITECTURE.md

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | DOC1 | Write two short documents: PRODUCT.md and ARCHITECTURE.md | 50 |
| [ ] | DOC2 | Each is about one page | 51 |
| [ ] | DOC3 | Written in your own words | 51 |
| [ ] | DOC4 | PRODUCT.md is present | 52 |
| [ ] | DOC5 | PRODUCT.md: Riya's real problem | 53 |
| [ ] | DOC6 | PRODUCT.md: the most important thing she needs to do | 53 |
| [ ] | DOC7 | PRODUCT.md: how people solve this today | 54 |
| [ ] | DOC8 | PRODUCT.md: what you do differently | 54 |
| [ ] | DOC9 | PRODUCT.md: what you added that was not asked for | 55 |
| [ ] | DOC10 | PRODUCT.md: which ideas you rejected | 55 |
| [ ] | DOC11 | PRODUCT.md: the look and feel you were going for | 56 |
| [ ] | DOC12 | PRODUCT.md: what you changed from the AI's first version | 56 |
| [ ] | DOC13 | PRODUCT.md: what you would build next | 57 |
| [ ] | DOC14 | PRODUCT.md: how you would know it worked | 57 |
| [ ] | DOC15 | ARCHITECTURE.md is present | 58 |
| [ ] | DOC16 | ARCHITECTURE.md: a diagram of an event's path from arrival to delivery | 59 |
| [ ] | DOC17 | ARCHITECTURE.md: your data model | 60 |
| [ ] | DOC18 | ARCHITECTURE.md: what happens if the app crashes in the middle of a delivery | 61 |
| [ ] | DOC19 | ARCHITECTURE.md: can an app receive the same event twice | 62 |
| [ ] | DOC20 | ARCHITECTURE.md: what the developer of that app should do about duplicates | 62 |
| [ ] | DOC21 | ARCHITECTURE.md: how you stop one slow app from delaying the others | 63 |
| [ ] | DOC22 | ARCHITECTURE.md: what breaks first at 100 times the traffic | 64 |
| [ ] | DOC23 | ARCHITECTURE.md: what you would change for 100 times the traffic | 64 |

## T. How it will be tested

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | T1 | Send 100 events within 10 seconds; every accepted event is recorded | 66 |
| [ ] | T2 | Make the receiving app fail, watch what happens, bring it back, and recover the events | 67 |
| [ ] | T3 | Send one event to a healthy app and to a failing one | 68 |
| [ ] | T4 | Use the product without instructions, on a laptop and on a phone | 69 |

## AI. The /ai folder

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | AI1 | An /ai folder in the repo with three parts; rough prompts and dead ends are fine, so do not tidy them | 72 |
| [ ] | AI2 | /ai/sessions: every session for this project, exported or copied from the tool | 73, 74 |
| [ ] | AI3 | Claude Code sessions from ~/.claude/projects/; Codex sessions from ~/.codex/sessions/; other tools exported as text or Markdown | 74 |
| [ ] | AI4 | Remove API keys, passwords and personal data before committing | 74 |
| [ ] | AI5 | Build in a new folder used only for this assignment | 77 |
| [ ] | AI6 | Start Docker and sign in to Paxel with a Y Combinator account | 78 |
| [ ] | AI7 | When building is finished, run Paxel's upload script from inside the project folder so it covers only this project (command at line 80) | 79, 80 |
| [ ] | AI8 | Allow 15–30 minutes; Paxel emails when the report is ready | 81 |
| [ ] | AI9 | /ai/paxel-report.pdf: the whole report for this project, saved as PDF or as full-page screenshots | 75, 82 |
| [ ] | AI10 | Report includes the five dimensions: steering, execution, engineering, product instinct and planning | 83 |
| [ ] | AI11 | Report includes your archetype | 84 |
| [ ] | AI12 | Report includes decision patterns | 85 |
| [ ] | AI13 | Report includes your growth edge | 86 |
| [ ] | AI14 | Report includes habit stats, such as model mix, planning share and prompt length | 87 |
| [ ] | AI15 | Report covers this project only, not your overall profile | 88 |
| [ ] | AI16 | Read Paxel's privacy policy first: prompt excerpts go to outside AI providers; scores, summaries and git details go to YC | 89 |
| [ ] | AI17 | If you do not use Paxel, or your tool is unsupported, say so in PROMPTS.md; raw sessions are then enough | 89 |
| [ ] | AI18 | /ai/PROMPTS.md is present | 90 |
| [ ] | AI19 | Pick the moments from your sessions; for each, paste the prompt and add two or three sentences | 91 |
| [ ] | AI20 | PROMPTS.md moment: the prompt that shaped the product or architecture most | 92 |
| [ ] | AI21 | PROMPTS.md moment: a time the AI was wrong, how you noticed, and what you did | 93 |
| [ ] | AI22 | PROMPTS.md moment: a prompt that failed, and how you rewrote it | 94 |
| [ ] | AI23 | PROMPTS.md moment: a decision you made against the AI's suggestion | 95 |
| [ ] | AI24 | PROMPTS.md: any rules files, skills or agent setup you used, and why | 96 |
| [ ] | AI25 | PROMPTS.md: the tools and models you used | 97 |
| [ ] | AI26 | PROMPTS.md: one thing in Paxel's report you disagree with | 97 |

## S. Submission

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | S0 | Submit: live URL, GitHub repo, demo video, AI sessions and Paxel report | 9 |
| [ ] | S1 | Reply to the message this came in with your links (reply channel) | 99 |
| [ ] | S2 | Check each link in a private browser window before replying | 99 |
| [ ] | S3 | Live URL on Vercel or another host | 100 |
| [ ] | S4 | Demo login, if the app needs one | 100 |
| [ ] | S5 | Keep the live URL running for 14 days | 100 |
| [ ] | S6 | GitHub repo with real commit history, not one final commit | 101 |
| [ ] | S7 | README.md with setup steps | 102 |
| [ ] | S8 | README.md with environment variables | 102 |
| [ ] | S9 | README.md with known problems (and any assumptions made, per C22) | 102, 115 |
| [ ] | S10 | PRODUCT.md and ARCHITECTURE.md submitted | 103 |
| [ ] | S11 | /ai folder submitted with sessions, Paxel report and PROMPTS.md | 104 |
| [ ] | S12 | Demo video, five minutes at most | 105 |
| [ ] | S13 | Demo video shows: send an event, make it fail, recover it, then explain one decision you are proud of | 105 |
| [ ] | S14 | Hours spent, roughly (does not affect score) | 106 |

## N. What comes next

| Done | ID | Requirement | Brief line |
|---|---|---|---|
| [ ] | N1 | If they move forward, a 45-minute call is set up | 114 |
| [ ] | N2 | On the call, walk through the code | 114 |
| [ ] | N3 | On the call, make a small change live using your usual AI tools | 114 |
