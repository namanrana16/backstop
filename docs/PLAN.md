# Final implementation plan

The one plan to follow. It takes GPT Astra's rewrite ([PLAN.astra.md](PLAN.astra.md)) over Claude's first version ([PLAN.claude.md](PLAN.claude.md)), with corrections from testing both. Why each change was taken or not: [review 05](design/reviews/05-astra-plan.md). How the product behaves: [the spec](design/backstop.md). Every item in the brief: [REQUIREMENTS.md](REQUIREMENTS.md).

| | |
|---|---|
| Brief received | Wednesday 23 December 2026 |
| Deadline | **Monday 28 December** |
| Live until | At least Monday 11 January 2027 |
| Effort | 13 hours planned. The brief suggests 10 to 12, so the cut list below is part of the plan |
| Status | Slices 1 to 8 built and tested on Claude's computer on 23 December, before any deployment. **Next: put it live, then slice 9.** See section 8 |

## 1. Tonight: get ready (30 minutes)

In a terminal, in this folder:

```
node scripts/setup.mjs
```

It installs the packages, switches on the three reviewer agents, makes `.env.local`, starts Git and then checks everything. It works only inside this folder and never overwrites your files. Run `npm run doctor` at any time to see what is still missing.

Then, by hand:

- [ ] Read the spec, above all sections 5, 6 and 8. **Approve it or change it.** You will defend it on a call.
- [ ] Save the claude.ai planning chat into `ai/sessions/claude-ai/`. It holds the project's first prompt.
- [ ] First commit, and push to a new GitHub repo.
- [ ] Optional: have GitHub run the tests on every push. Claude can't write to `.github` from a remote chat, so read [ci/test.yml](ci/test.yml) and copy it to `.github/workflows/test.yml` yourself.
- [ ] Supabase: two projects, live and test, in the same region. Put the three addresses in `.env.local`. Turn off the Data API in both.
- [ ] Railway: sign in with GitHub, or its trial restricts outgoing network. If it offers a region, pick the one nearest Supabase.
- [ ] Vercel: sign in with GitHub. Functions run in Washington unless you change the region; set it near Supabase.
- [ ] Docker Desktop on D, only for Paxel. Commands are at the end. **See it start by Saturday.**

**Build in Claude Code, or Codex, in this folder.** `npm run sessions` collects sessions from both. Work done in a claude.ai chat has to be saved by hand.

## 2. Slices

Each ends deployed, tested on the live address and committed. Hours assume AI writes most of the code and you read all of it.

| # | Slice | Spec | Hours | Finished when |
|---|---|---|---|---|
| 1 | **Skeleton.** Tables, all three hosts, worker heartbeat | 9–11 | 1.25 | The live page shows when the worker was last seen |
| 2 | **Receiving.** "Open a practice store" (workspace, sources, two apps), four senders, one-statement save, `load.mjs`. Tests 1–3, 13 | 12 | 1.25 | 100 events in 10 s to the live address, 100 found in the database |
| 3 | **Delivery.** Policy, claim, finish, hold, send. Practice apps. Tests 4–9 | 5, 13, 14 | 2.5 | An app fails, comes back, and its backlog arrives with every browser closed |
| 4 | **Practice panel.** Samples, burst, modes, "Simulate an outage" | 7 | 0.75 | A visitor can cause and end an outage |
| 5 | **Now.** Sentence, alerts and practice inbox, app rows, follow-up list. Test 11 | 4, 5.4, 6 | 2.25 | "Simulate an outage" tells the whole story on one screen |
| 6 | **Events.** List, search, event page, send again, send all again. Tests 10, 12 | 4, 5.5 | 1.25 | 100 events turned down with 422, then recovered: one, then the rest |
| 7 | **Riya's own apps.** `npm run operator` | 15 | 0.5 | A real address outside the site receives a signed event |
| 8 | **Finish.** Phone, keyboard, loading, 500 events, visual pass | 4, 8 | 1.25 | Someone who has never seen it recovers events on your phone with no help |
| 9 | **Hand in.** Documents, sessions, Paxel, video | SUBMIT.md | 1.5 | Every link opens in a private window |
| | Tonight's setup | | 0.5 | `npm run doctor` says "Ready to build" |
| | **Total** | | **13** | |

## 3. Days

| Day | Slices | Hours |
|---|---|---|
| Wed 23, evening | Setup. Slice 1 as well if you have the energy: it buys back Monday | 0.5 |
| Thu 24 | 1, 2 | 2.5 |
| Fri 25 | 3 | 2.5 |
| Sat 26 | 4, 5 | 3 |
| Sun 27 | 6, 7, 8 | 3 |
| Mon 28 | 9. Submit by the afternoon | 1.5 |

Friday decides the week. While doing other work on Saturday, leave the live address through a real 20-minute outage with the browser closed.

**If slices 1 to 3 have taken more than 6 hours, cut from the top, on Friday evening:**

| Cut | Saves | Cost |
|---|---|---|
| "Checkout completed" and the small push. Keep the 40 KB push: it's GitHub's sample and the long payload | 0.25 | None |
| Motion, and the Connect tab becomes plain text | 0.25 | Small |
| "Copy outstanding" | 0.25 | Small. The list stays |
| Retrying failed alert messages | 0.25 | Small. Say so in the README |
| Slice 7, the operator command. Add your one real app by SQL | 0.5 | Real: brief line 14. Explain it |

That reaches 11.5 hours. **Never cut:** saving before answering, separate lanes, automatic recovery, alerts, send again, the timeline, "Simulate an outage", the phone.

If you are ahead, in this order: try Hookdeck and Svix for 20 minutes each and write down what annoyed you (PRODUCT.md needs your opinion), a dark-room test of the colours on a phone, choosing event types per app.

## 4. How each slice is built

**First prompt**, in a new session:

> Read CLAUDE.md, docs/PLAN.md and docs/design/backstop.md. Don't write code yet. List anything in sections 9 to 15 that you would have to guess, and ask me. Then propose slice 1 as a list of files with one line each.

**Every slice after that**, in its own session:

> Slice N of docs/PLAN.md. Read the spec sections it names. Write the listed tests first and show me them failing. Then the code. Stop when the tests pass and tell me what you're unsure about.

Then:

1. `npm run typecheck` and `npm test`.
2. Ask for the `goldfish-code` agent on the diff, giving it only file paths and section numbers.
3. **Read the diff yourself.** You will change this code live on the call.
4. Commit, push, try it on the live address.
5. One line in `ai/notes.md` if the AI was wrong, a prompt failed, or you overruled it. Keep a screenshot of each screen's first version.

After slices 5 and 8, run `goldfish-user` against the live address with the goal "a customer called Kavya Shah paid and got nothing; find out what happened".

## 5. Before you call it done

| Check | Must happen | Brief |
|---|---|---|
| 100 events in 10 s, then 100 at once | Every 200 has a row. Anything else is reported, not hidden | T1 |
| Orders app failing, then working, browser closed | Everything arrives, nothing needs a click | T2, P2 |
| Orders app turning down 100, then working | Send one again, then all. Analytics app gets nothing extra | T2, P5 |
| Orders app failing or slow with 100 waiting, then one new event | Analytics app has it within 3 s | T3, P6 |
| Orders app refusing (401) | Card and inbox message within about 10 s; it recovers by itself once working | P3 |
| Worker stopped, events sent, worker started | Nothing lost. The page said so meanwhile | P1 |
| Worker killed in the middle of a delivery | The timeline says so, and the event arrives | ARCHITECTURE |
| One isolated failure, looked at the next morning | Still in the follow-up list, leading to the right attempts | P8 |
| Two workspaces | Neither can see the other | |
| Nothing at all, a 40 KB payload, 500 events | Usable on a laptop and a phone | D9, D10 |
| A person with no instructions | Does T2 on both | T4 |

## 6. Risks

| Risk | What to do |
|---|---|
| Friday runs over | The cut list, that evening |
| Railway credit runs out inside the 14 days | Look at projected use after 24 hours and before submitting. Allow $5. The page says when the worker is missing |
| Supabase and the worker end up far apart | `npm run doctor` shows the delay from your laptop only. Measure from the worker in slice 1 |
| It looks like every other AI dashboard | Sketch Now at two widths before writing it. Compare with section 8, not with taste |
| Docker won't run on this laptop | Skip Paxel and say so in PROMPTS.md. The brief says it costs nothing |
| Two AI tools editing at once | One at a time. Commit before switching. Behaviour changes go in the spec first |

## 7. Where the build differs from this plan

- It was built in one claude.ai session on the evening of 23 December, not in Claude Code over four days. So that chat is the main session to submit, and `npm run sessions` will not find it.
- Then GPT Astra reviewed the running product, found faults in it and fixed them; Claude checked that work and fixed what it found in turn. See [review 06](design/reviews/06-functional-qa.md) and `ai/notes.md`.
- It has been live since 24 December, 03:30. What was checked there, and what wasn't, is at the end of `ai/notes.md`.
- You haven't read the code yet, and you will be asked to change it live. Reading it is now the most important job. Start with `lib/engine/policy.ts`, then `lane.ts`, then `receive.ts`.

## 8. What is left

| When | What | Hours |
|---|---|---|
| Thu 24 | Done at night: accounts, deploy, most of section 5 live. Left: `node scripts/load.mjs <address> --at-once` from your laptop, and a phone | 0.25 |
| Fri 25 | Read the engine and its tests. Practise the live changes in [SUBMIT.md](SUBMIT.md), section 7. Change something you disagree with, and commit it | 2 |
| Sat 26 | A person who hasn't seen it tries it on a laptop and a phone. Fix what stops them. Try Hookdeck and Svix for 20 minutes each | 1.5 |
| Sun 27 | PRODUCT.md, ARCHITECTURE.md, PROMPTS.md in your own words. Astra reviews the code | 2 |
| Mon 28 | Paxel, video, submit | 1.5 |

## 9. Keeping things on D

C is nearly full. The project, its packages and builds are already on D, and Postgres is online. If `npm config get cache` shows a folder on C, move it: `npm config set cache D:\dev\npm-cache`.

Docker Desktop, if it isn't installed yet, from PowerShell in the folder with the installer:

```powershell
Start-Process -Wait -FilePath ".\Docker Desktop Installer.exe" -ArgumentList "install","--installation-dir=D:\Docker","--wsl-default-data-root=D:\Docker\wsl"
```

If it is installed already: Settings, Resources, "Disk image location". If that fails with "Failed to apply settings", uninstall and use the command above; that deletes existing containers and images.

Claude's own Linux environment in the desktop app can't be moved off C, and isn't needed: Claude Code runs without it.
