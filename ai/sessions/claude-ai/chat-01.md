# Repository audit

6 messages copied from Claude Desktop. Personal details and private links are redacted.

## 1 User

~~~text
[Pasted text]
You are doing an adversarial, READ-ONLY audit of this repository against the original "Take-home: the missing events" assignment. ### Strict Operating Rules (Plan Mode) - **No edits, no blueprints yet:** Do NOT create, edit, or delete files, and do NOT write an implementation plan or speculative architecture redesign yet. Output defects, evidence, and triage recommendations only—wait for my decisions before proposing code changes. - **Verify, don't trust:** Do NOT praise the code or repeat claims from comments, `README.md`, `PRODUCT.md`, or `ARCHITECTURE.md` as fact. Trace the actual implementation, schema, runtime config, and host limits. - **Safe local runtime checks allowed:** Use Bash strictly for read-only inspection, existing tests/typecheck/build, and safe inline local probes (`curl`, `node -e`, `python -c`) against a local dev/test instance if it can run without modifying tracked files or leaving persistent junk. If a check cannot be run safely without writing a file or touching a database with real data, mark it `Unverified (needs repro script)`. - **Do NOT touch the live deployment destructively:** If a live URL exists in config or docs, do NOT send burst traffic, slow/fail simulations, SSRF probes, or state-changing requests to it. Treat live behavior as `Unverified (requires manual live check)` unless verified purely from repo/host config. - **Session & secret safety:** Because this transcript goes into `/ai/sessions` and may be uploaded to Paxel, NEVER run `cat .env`, dump environment variables, or echo real API keys, signing secrets, tokens, or credentials—only check key names (e.g., `.[domain]` or `process.env.*` references) and whether secret files are tracked in git. --- ### 1. Core Assignment Fit & Architecture / Concurrency Trace an event end-to-end through the real code against all 6 core requirements: - **Accept durability (no silent drops):** Does ingestion durably commit to the DB/queue *before* returning `2xx`? What happens if DB write fails mid-request, the process restarts, or the client disconnects? - **Burst test (100 events in 10 seconds):** Look for DB pool exhaustion, synchronous fan-out inside the ingest handler, SQLite write locks, serverless concurrency limits, rate limits, or missing indexes. - **Crash mid-delivery & double-processing:** What happens if the worker dies *after* the destination receives the POST but *before* the DB updates status? Verify atomic claims/leases (`SKIP LOCKED`, lease tokens, fencing), stale-lock recovery, and bounded at-least-once semantics. Can two workers deliver the same attempt concurrently? - **Slow-app isolation / noisy neighbor:** If App B hangs for 30s or returns 500s on 100 events, can it starve App A's workers, exhaust HTTP sockets/connections, or stall the retry loop (head-of-line blocking)? Check explicit connect/read/total timeouts, response body size caps (aborting/draining oversized responses), and per-destination concurrency limits or circuit breaking. - **Automatic recovery & retry classification:** Check exponential backoff + jitter (thundering herd on recovery). Check which codes retry vs terminate (`408`, `429` honoring `Retry-After`, `5xx` vs `400/404/410/422`) and how `401/403` (rotated secret) are surfaced so they neither silently drop nor loop forever. - **Visibility & alert/attention model:** Can [developer] immediately tell when something needs her because auto-retry stopped? Is the full history recorded (what arrived, where it went, status/headers/body/latency per attempt) without overwriting prior failures? - **Replay integrity (1 or hundreds):** Can batch replay run without hitting HTTP timeouts or OOM? Does replay preserve original raw payload bytes and append attempts instead of erasing history? Does replaying a failed delivery for App B accidentally re-send to healthy App A? Is replay idempotent against double-clicks, and safe if a destination is paused/deleted mid-replay? - **Ingestion edge cases:** Raw body preserved *before* JSON parsing (for HMAC)? Duplicate incoming event IDs from Stripe/Shopify/GitHub? Non-JSON, invalid UTF-8, empty body, or oversized payloads (clean `413`, not crash/OOM)? Weird headers, long URLs/IDs, and timestamp clock skew? - **Host/deployment reality:** Check actual hosting config (serverless max duration, background worker separation, cron granularity, free-tier sleep/cold starts, ephemeral filesystem). Does recovery actually run when nobody has the browser open? ### 2. Security & Abuse Paths Check concrete exploit paths, not generic checklists: - **SSRF (highest priority):** When registering or delivering to a destination URL, can a caller reach `[id]`, `[id]`, `::1`, `::ffff:[id]`, RFC1918 private IPs, link-local / cloud metadata (`[id]`), decimal/hex/octal IPs, or DNS records resolving to private IPs (DNS rebinding / TOCTOU)? Are redirects (`301/302/307/308`) blocked or re-validated per hop? - **Signatures & crypto:** Are outbound deliveries HMAC-signed with timestamp + unique event/delivery ID headers (enabling idempotency and replay protection downstream)? Is signature verification constant-time (`timingSafeEqual`) everywhere? - **Ingest & built-in simulator abuse:** Can unauthenticated callers flood the DB with huge or rapid payloads? Can the built-in "send sample events" or "succeed / fail / slow" simulator act as an open HTTP proxy or DDoS amplifier against arbitrary third-party URLs? - **Secrets & data exposure:** Are signing secrets/tokens masked in the UI, excluded from client bundles, redacted from logs/error responses, and encrypted/hashed rather than stored plaintext? Check `git ls-files` / git history risks without printing secret values. - **UI/Payload XSS & DoS:** What happens if a stored payload contains `<script>`, `<svg onload=...>`, `javascript:` URLs, prototype-pollution keys (`__proto__`), deeply nested JSON, or a 1MB single-line string? - **Auth, injection & headers:** SQL/filter/query injection, CSRF/origin checks on state-changing endpoints, rate limits on auth and replay-all, and demo-login exposure. ### 3. Product Thinking, Simulator UX & Anti-Slop Audit Judge as an evaluator opening the live URL *for the first time with zero instructions*: - **Morning-after 3-second test ([developer]'s lens):** After a 20-minute outage, is it immediately unmistakable (a) what needs her attention, (b) which events/apps/customers are affected, and (c) how to recover them? - **Zero-setup evaluator flows:** Count clicks and guesswork required to execute: (1) send 100 events in 10s, (2) fail → observe → recover → replay, (3) fan-out one event to a healthy app and a failing app. - **Anti-slop check (against assignment rubric):** Flag untouched component library/default themes, purple gradients/glowing cards/emoji icons/decorative fluff, vague marketing copy ("Supercharge..."), fake/static/dead stats, buttons, or charts, flat visual hierarchy, and unhelpful empty/error/loading states. - **Messy data, phone & keyboard:** Check behavior at 0 events, 1 event, 500+ events (backend vs current-page-only pagination/filtering), huge unbroken payloads/URLs, ~375px mobile viewport, keyboard-only navigation (focus rings, Escape, tab traps), and slow network/error rollback. - **Unrequested feature, scope cuts & maintainability:** Critique the extra feature added beyond the prompt—is it genuinely highest-leverage for [developer], or filler? Flag anything over-engineered (especially code that would be hard to explain or tweak in a 45-minute live coding call) and suggest what to cut rather than polish. ### 4. Tests & Code-vs-Docs Truth Check - **Test signal vs theater:** Run the existing test suite, typecheck, and build (report exact pass/fail output without pasting secrets). Do tests actually assert the *hurt-most*
[End pasted text]
shopify-assignment
[image omitted]
Folder
Run this in Plan mode with opusplan in elephant goldfish model spawning sonnet sub agents.
~~~

## 2 Claude

~~~text
I’ll run this as a read-only audit. I keep the full context (the elephant), and fresh Sonnet sub-agents with no shared memory (the goldfish) each audit one slice and try to refute the findings. First I’m mapping the repo and pulling the assignment text.
The shell on your computer won’t start because the disk is low on space, so I’ll copy the repo into my own sandbox and audit it there. That also means your tracked files can’t be touched.
Used Vercel, used Railway, and 63 more steps
Read held.png
Read phone-turned-down.png
~~~

## 3 User

~~~text
I will be not available for now, allow all connections or permissions except for editing anything in code or on github , vercel , supabase , railway etc.
~~~

## 4 Claude

~~~text
My reruns confirm the alert-silence findings. The security goldfish is still working, so I’m covering its key questions directly as well.
The security report is in. It raised one thing I’d missed, an event type of
__proto__
breaking the Events list. I’m checking that before it goes in the report.
Claude Docs
·
Anyone with the link
My own check caught an error in the write-up:
main
is missing migration 002 as well. I’m correcting that.
The audit is finished, and nothing was changed in your code, GitHub, Vercel, Supabase or Railway:
[link]
.
Verdict:
the delivery core holds up. I found no way to lose an accepted event, and a resend never reaches the healthy app. All 313 tests, the typecheck and the build pass.
Fix these four before submitting:
The submission is incomplete.
PRODUCT.md
ARCHITECTURE.md
PROMPTS.md
GitHub opens on old code.
main
dev-1
One visitor can block everyone’s practice store.
One unresolved event silences later alerts.
Also deal with
docs/PLAN.md
, which is public and says
“You haven’t read the code yet”.
About this run:
dev-1
The questions below will wait until you’re back.
Claude’s response was interrupted.
~~~

## 5 User

~~~text
The main branch is updated so you can test the analysis plan on the updated code.
~~~

## 6 Claude

~~~text
I’ll pull the new
main
into a throwaway sandbox copy and re-test every finding against it. We’re still in plan mode, so your folder, GitHub and the hosts stay untouched.
The application code on
main
is byte-for-byte what I audited; only documents differ. I’ll read those changes, then rerun the tests and defect probes on this exact commit.
The control run is suspicious: a deliberate break that must fail passed, and the harness says it never touched the file. So those mutation results can’t be trusted yet. I’m fixing the harness first.
That’s now solid. The control break makes 18 tests fail, while six serious breaks at once leave all 313 passing. I’m checking your local folder’s git state, then updating the document.
Claude Docs
·
Anyone with the link
I re-tested the analysis on the new
main
(
[id]
).
The plan stands, because every code defect I re-tested is still there.
The application code on
main
is identical to what I audited and to what’s live; your update changed only documents. Tests (313 of 313), typecheck and build all pass.
What your update fixed
Still there when re-run on
main
The test gap is now proven.
I broke six important things at once, in memory only, and all 313 tests still passed. One of them made the receiving address answer 200 to everything. A control break failed 18 tests, so the check itself works. That’s why the safety-net tests come first in the plan.
Still yours to do
PRODUCT.md
ARCHITECTURE.md
PROMPTS.md
docs/PLAN.md
main
main
For
ai/notes.md
, if you want it:
“Claude’s first test-gap check passed even with a deliberate break, so the check itself was broken; a control run caught it.”
[link]
. If you approve it, I’ll start with the safety-net tests and edit only your local folder. If you’d rather change something, tell me what, or edit the document directly.
Proposing a plan
Stopped
Claude’s response was interrupted.
~~~
