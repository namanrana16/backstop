# Raw sessions

| Folder | Source | How it gets here |
|---|---|---|
| `claude-code/` | Claude Code on Naman's computer | `npm run sessions` |
| `codex/` | Codex on Naman's computer. Only sessions started in this folder are copied; other projects are never touched | The same command |
| `claude-ai/` | Planning chat on claude.ai, 23 December 2026 | Copied by hand. It holds the first prompt of the project, so it can't be left out |

Before committing, run `npm run sessions:check`, then skim the files. The check finds common key formats, workspace links and receiving addresses, most values given to secret-looking names and flags, cookies, emails, and usernames in paths.

It does not find:

- people's names or phone numbers;
- anything inside images;
- secrets with no recognisable name or shape, such as a bare token pasted on its own;
- values that look like code or prose: names joined by dots with at most a digit at the end of each (`password=correct.horse2`), a lowercase name whose value has no digit or is under six characters (`password=correcthorse`), or a short all-letter word after `--password `;
- a number of up to seven digits given to a name with "token" in it, because most of those are limits;
- a name and its value in one object, when a nested object, a list over several lines or an apostrophe stands between them;
- the rest of a quoted value that has spaces and also a backslash, or runs past 300 characters: only the first word goes.
