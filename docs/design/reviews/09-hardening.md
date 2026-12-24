# Review 09: signature example, browser headers, GitHub checks, README

24 December 2026. One cold Sonnet review of one slice. Each finding was reproduced or read in the code before it was accepted.

| Finding | Outcome |
|---|---|
| The signature check meant for copying accepted a forged request if its secret was empty, as after `process.env.SECRET ?? ''`. Anyone can sign with an empty key | Accepted. It refuses everything until the secret has at least 24 bytes |
| The page for an address that leads nowhere was made when the site was built, so it had no nonce. The browser blocked all its scripts and styles | Accepted. It is our own page now, made on request, and every page has the policy |
| The README said nothing is delivered by a new version on an old database. In fact the app gets the event, we fail to write down its answer, and it goes out again every 30 seconds | Accepted. That is worse than what we had written, and now says so |
| The tests passed with the policy switched off for every page, and with Next.js not told the nonce | Accepted. Both now fail |
| "Every header" left out `Content-Type` and `User-Agent`, and the sender's `Content-Type` is in fact passed on | Accepted. The test had skipped those two by name |
| "The same event again about once a minute": with several waiting they take turns | Accepted. Reworded |

Before the review, the policy also turned out to block the Next.js development tools, which use inline styles. Those are allowed in development only.

Not checked: the GitHub workflow has not run on GitHub yet. Its steps passed in a clean copy with Node 22 and no environment values, on Postgres 16. GitHub will use 17.
