# Cold review: "The way back"

Scope: `docs/design/backstop.md` section 14 "The way back" and the text around it, its rows in section 15, and tests 44 and 45 in section 16. Read against `app/`, `lib/` and `scripts/`. Nothing was run. Background from the coordinating conversation was handed to me and ignored.

## What the section proposes

Each workspace opened on a device is remembered in an `HttpOnly` cookie holding up to 8 workspace links. Alerts end with `<site>/open/<workspace id>`, which redirects a remembering device and asks any other for the link once. The front page offers up to 3 remembered workspaces and can forget them all. The operator can list real workspaces and show a current link without replacing it.

## Findings

Counts: 0 Blocker, 2 Major, 11 Minor.

| ID | Severity | Where | What goes wrong | Suggested fix |
|---|---|---|---|---|
| W1 | Major | 14, "Up to 3, the latest first" against "so that trying things out never pushes out a real workspace" | Riya opens her real store, then three practice stores. The cookie keeps her store, but the front page shows only the three practice stores. The second way back is gone, and test 44 (eight practice stores) still passes. | On the front page, list real workspaces first, then practice stores by latest. Add that case to the test. |
| W2 | Major | 14, "for 400 days"; "Not your computer? Forget these"; against "No copy stays behind on a shared computer" | Riya opens her link once on a colleague's or shop computer. Nothing says it was remembered. For 400 days anyone who visits `/` gets "Go back to Riya's store", with customers and Connect, one press away. The only way to forget is on the front page, which a person working from `/w/...` or an alert never visits, and it is missing when the database is unreachable. Browser history already holds the link, but clearing history no longer removes it. | Say on first remembering, inside the workspace, "This device will remember this store", with "Don't remember". `forget` for that one workspace must also stop later page opens from adding it again. Shorten to about 30 days, renewed on each open. State the shared-computer trade-off in the text. |
| W3 | Minor | 14, table row "It is another workspace ... nothing is opened" | The page learns the id from `remember`'s answer, and that answer has already set the cookie. The other workspace is now remembered and offered on the front page, although she was told nothing was opened. | Send the expected id in the body. `remember` sets the cookie only when it matches, and answers 409 otherwise. |
| W4 | Minor | 14, "takes the last 40 characters from 0 to 9 and a to f that stand together" | (a) `/w/<token>/events?q=<40-hex commit sha>`, a natural GitHub search, yields the sha. (b) A pasted receiving address `/in/<token>` answers "may have been replaced", and she may ask for `new-link`, shutting everyone out. (c) A capital added by a phone keyboard fails. | Take the 40 after `/w/`; otherwise accept only if the whole trimmed input is 40 hex, case ignored. For `/in/`, say it is a receiving address. |
| W5 | Minor | 14, "One field for the link" | If the form is submitted before the page's script runs, a native GET puts the whole link in `/open/<id>?...`, and so in server logs and history. | No `name` on the field (or `method=post`), button disabled until ready, `autocomplete=off`. |
| W6 | Minor | 15, `POST /api/forget` | It is outside `/api/w/`, so it does not get `requireSameOrigin` from `route()`. Another site submits a form to it as a top-level navigation, the `Set-Cookie` that clears the cookie is accepted, and she loses the way back. | State that `forget` applies the same-origin check and is `no-store`. Add it and `/open/:id` to the route list of test 12. |
| W7 | Minor | 14, "The answer sets the cookie" | Two tabs restored at once both send the old cookie; the later answer drops the other workspace. A `remember` still in flight when she presses "Forget these" puts its workspace back. | Accept and say so, or use one cookie per workspace (named by id), which has no read-modify-write and lets one be forgotten. |
| W8 | Minor | 14, "It has room for 8 ... oldest of them first" | Undefined: whether "oldest" means made or last opened; which goes when all 8 are real; whether a practice store opened while 8 real ones are held is dropped at once. The separator, and what to do with a damaged or oversized cookie, are also guesses. | Evict practice by least recently opened, then real by least recently opened, never the one being added. Accept only 40-hex entries, at most 8. |
| W9 | Minor | 14, "Who opens it" | A malformed id (`/open/abc`) passed to a `uuid` column gives an error page, unlike an unknown id. With the database down, a remembering device has no defined answer: the paste page would wrongly say to use the link. | Treat a non-uuid as unknown, without querying it. On database failure say "Can't reach Backstop. Try again", for every id. |
| W10 | Minor | 14, "The cookie opens nothing by itself" and "no script can read it" | With the cookie, `/open/<id>` gives out the link, and `/` lists the ids. A same-origin script can `fetch` both and read the token from the final address of the redirect. So the text overstates what `HttpOnly` protects. | Redirect only when `Sec-Fetch-Mode` is `navigate` (or absent), and reword: the cookie is as sensitive as the links in it. |
| W11 | Minor | 14, "Every command takes a workspace's id" | `newLink` in `scripts/operator.ts` updates `where id = $1 and token = <what was typed>`. Given an id, it changes nothing and says "Somebody else changed this link". HELP also still says "the last part of its address". | Say the command resolves the argument to id and current token first. Test `new-link` by id. |
| W12 | Minor | 14, "An alert ends with" | The message about an ended hold (`lib/engine/summaries.ts`) is a second sender; "alert" leaves open whether it gets the link. A worker rolled out before the site sends links that answer "There is no page here". | Say every message ends with it, and roll out the site before the worker. |
| W13 | Minor | 16, tests 44 and 45 | The list has two tests numbered 44 and two numbered 45, so "test 44" is ambiguous. | Renumber the new ones. |

---

# What we did with it, and with the reviews of the code and the screens

26 December 2026. Naman asked for three ways back to a workspace after the alerts had lost their link: a safe link in the alert, a command for a lost link, and "Go back to your store" on the front page. Three cold reviewers: this one read the design before any code, a second read the code and planted faults in it, and a third used the screens as Riya, with only a Slack message and a password manager.

## The design, above

| Finding | Now |
|---|---|
| W1, W3 to W6, W8 to W13 | Taken. The rules are in section 14 |
| W2, a device keeps the way back for 400 days | Partly. 180 days, renewed at each visit, and "Forget what was opened here". No question the first time and not 30 days: the browser's history holds the link itself, and outages are rarer than a month |
| W7, two pages opened in the same second | Written down, not solved. The other one is remembered the next time |

## The code

| Finding | Now |
|---|---|
| Five faults that no test noticed: a script could read the link, a wrong workspace could open, the front page could offer nothing, a message in the panel could lead anywhere, the page could stop remembering | Tests for the first four, and each fault was planted again to see it caught. The last is step 5 by hand in `docs/LIVE-TESTS.md` |
| An id in capitals was called another workspace | Taken |
| "Your own link may work already" while the database is gone | Not true, removed |
| After "Forget" the focus was lost and nothing was said | It says "Forgotten", and has the focus |
| Spec and screens had different words, and two tests the same number | Corrected |

## The screens

| Finding | Now |
|---|---|
| A teammate who never had the link wasn't told whom to ask. "Holds no key" beside a field for a link read like a contradiction | "Never had a link? Ask a teammate who uses Backstop, or whoever runs it." |
| An empty field, half a link and the alert's own link all got the same answer | Each has its own |
| Two buttons with the same words for two practice stores | "Your latest" and "an earlier" practice store |
| Someone without the link can't see whether the store is on fire | On purpose. The message itself says what is wrong and that the events are safe. More would be for everyone in the channel, for ever |
| "Check its signing secret" doesn't say where | It is the app's own setting, not ours. Older than this change |
| The button for a sample is gone from Now after the first one | On purpose: Now is for what needs her. The Practice panel has them all. Older than this change |
| "3 events safe here" and "4 delayed events with no customer" | Both true: the fourth is from an earlier, healed hold. Older than this change |
