# Plan

About 13 hours over 5 days, plus 45 minutes of setting up. The brief suggests 10 to 12 and says to cut scope rather than go far past it. The cut line is in section 19 of [the spec](design/backstop.md).

The brief arrived on Wednesday 23 December 2026, so the deadline is **Monday 28 December**. The live address must then stay up for 14 days, until Monday 11 January 2027.

## Before any code: Wednesday evening (about 45 minutes, not counted above)

Blocking:

- [ ] Keep everything large on D. C is nearly full. See "Using the D drive" below.
- [ ] Read the spec and approve it or change it, section 5 and section 8 above all. You have to defend it on a call.
- [ ] Save the planning chat from claude.ai into `ai/sessions/claude-ai/`. It holds the first prompt of the project.
- [ ] `git init`, first commit, push to a new GitHub repo. Commit as you go from here on: the history is part of the submission.

- [ ] Switch on the three reviewers. Claude can't write to `.claude` from a remote chat, so copy them yourself, in PowerShell, in this folder:

```powershell
New-Item -ItemType Directory -Force .claude\agents | Out-Null
Copy-Item docs\agents\*.md .claude\agents\
```

Accounts, all free: GitHub, Vercel, Supabase (two projects: live and test, same region), Railway (connect GitHub, or its trial restricts outgoing network), Y Combinator (for Paxel).

Tools, in PowerShell:

```powershell
node --version      # 22 or newer
git --version       # includes Git Bash, which Paxel's command needs
docker --version    # Docker Desktop, only for Paxel
claude --version    # Claude Code
```

### Using the D drive

| What | Where it goes |
|---|---|
| This project, `node_modules`, builds | Already on D, because the folder is |
| npm's download cache | `npm config set cache D:\dev\npm-cache` |
| Docker Desktop, only needed for Paxel on day 5 | Install it on D with the command below |
| Postgres | Nothing to install. Live and test databases are on Supabase |
| Claude's Linux environment in the desktop app | Can't be moved off C. Not needed: Claude Code runs without it |

If Docker isn't installed yet, download the installer, then in PowerShell in the download folder:

```powershell
Start-Process -Wait -FilePath ".\Docker Desktop Installer.exe" -ArgumentList "install","--installation-dir=D:\Docker","--wsl-default-data-root=D:\Docker\wsl"
```

If it is installed already: Docker Desktop, Settings, Resources, "Disk image location", and pick a folder on D. Some people report that this fails with "Failed to apply settings". If it does, uninstall and use the command above; that deletes existing containers and images.

Don't move Claude's folder in `AppData` with a junction or point `TEMP` at D. Both are reported to break the desktop app's Linux environment.

Google's Elephant-Goldfish plugin is optional. The three reviewers above work without it. It adds a longer staged review:

```powershell
claude plugin marketplace add google/elephant-goldfish-model
claude plugin install egm@egm
```

**Build in Claude Code, in this folder.** Then every session is saved on your computer, `scripts/export-sessions.mjs` can collect them, and Paxel can read them. Work done in a claude.ai chat gets neither.

Try Hookdeck's and Svix's free plans for 20 minutes each and write down what annoyed you. PRODUCT.md needs your opinion, not ours.

## Days

| Day | Slices | Hours | Finished when |
|---|---|---|---|
| 1, Thu 24 | 1 Skeleton on all three hosts, `scripts/migrate.mjs`. 2 Receiving | 2.75 | `load.mjs` sends 100 events to the **live** address and every accepted one is in the database |
| 2, Fri 25 | 3 Worker and lanes | 2.75 | On the live address, an app fails, comes back, and its backlog arrives with no clicks. There is no Practice panel yet: switch the app's mode in the database |
| 3, Sat 26 | 4 Practice panel. 5 Now screen | 3.25 | "Replay last night" tells the whole story on screen |
| 4, Sun 27 | 6 Events and send again. 7 Phone, loading, 500 events, visual pass | 2.5 | Someone who has never seen it does T2 on your phone with no help |
| 5, Mon 28 | 8 Documents, video, Paxel, submit | 2 | Every link opens in a private window |

Past the cut line, in order: add app and paste a real secret (1 h), outgoing messages (0.5 h), QR code and "Copy customer list" (0.25 h).

Day 5 is the deadline itself, so there is no spare day. Install Docker and check that it starts by Saturday, and aim to submit by Monday afternoon. If you can start slice 1 on Wednesday evening, everything moves earlier and Monday becomes the buffer.

Day 2 is the risk. If slices 1 to 3 pass 7 hours, take the cuts named in the spec that evening, not on day 5.

## First prompt for Claude Code

> Read CLAUDE.md and docs/design/backstop.md. Don't write code yet. List anything in sections 10 to 14 that you would have to guess, and ask me. Then propose slice 1 as a list of files with one line each.

## Every slice

1. Test first for anything in `lib/engine/`.
2. `goldfish-code` on the diff, given only file paths and section numbers.
3. Read the diff yourself. You will be asked to change this code live.
4. Commit. Deploy. Try it on the live address.
5. One line in `ai/notes.md` if anything surprised you. Save a screenshot of the first version of each screen: PRODUCT.md asks what you changed from it.
