# Raw sessions

| Folder | Source | How it gets here |
|---|---|---|
| `claude-code/` | Claude Code on Naman's computer | `npm run sessions` |
| `codex/` | Codex on Naman's computer. Only sessions started in this folder are copied; other projects are never touched | The same command |
| `claude-ai/` | Planning chat on claude.ai, 23 December 2026 | Copied by hand. It holds the first prompt of the project, so it can't be left out |

Before committing, run `npm run sessions:check`, then skim the files. The check finds common keys, passwords, emails and usernames in paths. It does not find people's names, lowercase `password=...` text, or secrets inside images.
