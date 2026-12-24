# Backstop: working rules

A webhook inbox for a small team. It saves every event before acknowledging it, delivers to each app in its own lane, and says which customers to follow up when something breaks.

The plan is `docs/PLAN.md`. `docs/PLAN.astra.md`, `docs/PLAN.claude.md` and `docs/design/reviews/` are history: never build from them.

Commands: `npm run dev`, `npm run worker:dev`, `npm test`, `npm run typecheck`, `npm run migrate` (add `-- --test` for the test database), `npm run doctor`.

Read `docs/design/backstop.md` before changing anything in `lib/engine/`. It is the source of truth. If code needs to differ, change the document first and say so.

## How we work: elephant and goldfish

- **Elephant**: the main session. Holds the context, talks to Naman, owns the design document.
- **Goldfish**: a fresh subagent with none of that context. Reviews what is written, not what we meant.

For each slice of work:

1. Elephant updates the spec if behaviour changes. For a new or changed rule, run `goldfish-design` on that section.
2. Write the failing test, then the code. Mechanical, well-described work can go to a Sonnet or Haiku subagent with file paths and a clear finish line.
3. Run `goldfish-code` on the diff. Give it file paths and section numbers, never our reasoning.
4. Naman reads the diff and commits. Small commits, one idea each.
5. After screens change, run `goldfish-user` against the deployed address.

A goldfish finding is a claim, not an order. Check it. Record rejected ones with a reason in the review file.

## Hard rules

- Never answer 2xx to a sender before the transaction commits.
- Never give up on an event because an app is down, refusing or slow. Only a "turned down" answer stops it. See spec 5.1.
- Never set a held app's `next_probe_at` to null.
- An HTTP 2xx means the app accepted the event. Never write "fulfilled", "processed" or "fixed".
- Never merge two events because their bodies match. Only a sender's own id can mark a repeat.
- Every change to a delivery or a lane goes through `lib/engine/lane.ts`, under the app's row lock.
- Every timing and threshold for deliveries and holds lives in `lib/engine/policy.ts`.
- Lanes never share a limit. No `Promise.all` across apps.
- All times come from the database clock.
- Never show a number that isn't counted from the database. No fake charts, no buttons that do nothing.
- Made-up data only. Never real customer data.
- No secrets in prompts, code or fixtures. These sessions are submitted.
- Ask before adding a dependency. No ORM, no component library, no `create-next-app` template.

## Words and looks

- Use the words in section 2 of the spec. "App", not "destination" or "endpoint". "Send again", not "replay". "Turned down" is 422 and the like; "refusing" is 401 and the like.
- Say what happened, what it means for her, and what to do. Name the app and the status code.
- Style with the tokens from section 8. No gradients, glows, emoji, or rows of equal stat cards.
- Every screen needs its empty, loading, error and 500-event state, at 375 px and with a keyboard.

## The submission

- `PRODUCT.md`, `ARCHITECTURE.md` and `ai/PROMPTS.md` are written by Naman in his own words. Point out mistakes and gaps in them. Do not draft them.
- When a prompt fails, the AI is wrong, or Naman overrules a suggestion, offer a one-line entry for `ai/notes.md` straight away.
