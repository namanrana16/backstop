# Submitting

[REQUIREMENTS.md](REQUIREMENTS.md) has every item in the brief. This is the order to do the last ones in.

## 1. Their four tests, on the live address

- [ ] `node scripts/load.mjs <address>` (written in slice 2): 100 events in 10 s, then 100 at once. Every accepted one is recorded
- [ ] Orders app failing, then working: recovers alone. Then turning events down (422), then working: send one again, then all
- [ ] One event with one working and one failing app
- [ ] The rest of the table in section 5 of [PLAN.md](PLAN.md)
- [ ] A person who hasn't seen it, on a laptop and on a phone. Don't help. Write down where they stop

## 2. Documents

- [ ] PRODUCT.md and ARCHITECTURE.md: your words, about a page each, comments deleted, describing what was **built**
- [ ] README.md: setup tried from a clean clone, environment variables, known problems, assumptions, hours
- [ ] ai/PROMPTS.md: all seven sections

## 3. Sessions

```powershell
npm run sessions -- --dry-run
npm run sessions
npm run sessions:check
```

- [ ] Claude Code and Codex sessions are both there, including GPT Astra's planning session from 23 December
- [ ] The claude.ai planning chat is in `ai/sessions/claude-ai/`
- [ ] Skimmed by eye for names and anything the check can't know

## 4. Paxel

Read its privacy policy first. It sends excerpts of prompts and replies to outside AI providers, and scores, summaries and git details to Y Combinator. You can skip it: say so in PROMPTS.md and, the brief says, you lose no marks.

- [ ] Docker Desktop running, signed in to Paxel with a Y Combinator account
- [ ] In **Git Bash**, not PowerShell and not WSL, so that it finds the sessions in your Windows user folder:

```bash
cd /d/path/to/shopify-assignment && curl -fsSL https://paxel.ycombinator.com/upload.sh | bash
```

This runs a script straight from the internet, so open the address in a browser and read it first. We haven't tested it on Windows.

- [ ] Allow 15 to 30 minutes. Save the whole report **for this project** as `ai/paxel-report.pdf`: five dimensions, archetype, decision patterns, growth edge, habit stats
- [ ] Do this with an hour to spare, not at the end

## 5. Video, 5 minutes at most

| Time | Show |
|---|---|
| 0:00 | Riya's morning, in one sentence. The calm screen |
| 0:20 | Send one payment. Both apps have it. Its timeline |
| 0:50 | "Simulate an outage". Orders app holds, Analytics app carries on, it recovers with no clicks |
| 1:50 | Who was late, in the follow-up list |
| 2:20 | Orders app turns events down with 422. The card, the message in the inbox, and "Copy outstanding" |
| 2:50 | Switch it back. Send one again, then all |
| 3:20 | The same thing on a phone |
| 3:40 | One decision you're proud of. Candidate: an app that is down is never the event's fault, and how testing two AIs' rules against each other settled it |
| 4:30 | What was left out, and why |

## 6. Send

- [ ] Repo public or shared, real commit history, no `.env` in it
- [ ] Every link opened in a private window. No login is needed; say so in the message
- [ ] Reply to the message the brief came in: live address, repo, video, hours spent
- [ ] Check the live address every couple of days for 14 days: Railway credit, Supabase status

## 7. Before the call

Practise making each of these changes once, with a test: a new retry wait; treat 409 as trouble instead of turned down; hold after 5 failures instead of 3; add a source type; add a column to the timeline.
