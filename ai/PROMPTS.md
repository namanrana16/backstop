# How I worked with AI

## The prompt that changed the delivery rules

> GPT astra has made some suggestions to the plan and updated the plan, Look into the modificatians and see if they are legit , be critical to your work and after matching them with the requirements from the assignment , write the Final implementation plan and setup all the tools for it.

Claude had written the plan, and I asked Astra to challenge it. I then asked Claude to judge both against the assignment. Running the same outage through both proposals settled a disagreement about 404s. In the [simulation](../docs/design/reviews/05-astra-plan.md), treating a 404 as a permanent rejection left all 40 events for Riya to resend. Backstop keeps retrying and warns her about repeated refusals.

## A mistake we caught before release

> astra made some changes and added them in the design spec doc. Implement them on prod and run a local test , then live test to see those are positive changes and nothing breaks

Astra switched on database certificate verification. The code passed locally, where the database was on the same machine, but it was missing the certificate authorities needed for our hosted connection. A reviewer caught the gap when I asked for a check before release. We kept verification on, added the public roots for Supabase hosts and checked the hosted path. [Review 16](../docs/design/reviews/16-pass-2.md) records the correction.

## A prompt that didn’t work

> the plan looks good , you can start the implementation using elephant goldfish model. You can also use Astra for any heavy complex tasks , I have connected the MCP for Chat GPT Codex.

That Claude session couldn’t reach Codex. I had bundled starting the build with a handoff that depended on a connector being available. Once Astra had made changes, I gave Claude a different starting point.

> astra has started the build and made some changes. resume the work from that. Try to continue the deployment as well using the services mentioned in the plan.

This time the handoff was the code on disk. Claude could inspect the changes, run the tests and challenge the fixes directly.

## A decision I pushed back on

> One trade-off to know about: alerts no longer link to the page, because that link is the only key to a store. It's safer, but Riya has to keep her link somewhere. Can you do a trade off analysis on this and come up with ways to mitigate the trade off

The first two sentences were Claude’s explanation, which I pasted back. I agreed that putting the private workspace link in a shared alert was risky. I disagreed with leaving Riya to hunt for a bookmark at 2 a.m.

I asked for alternatives and kept three. An alert opens the store on a browser that already knows it. The home page offers previously opened stores. If the link is lost, the operator can retrieve it without invalidating everyone else’s copy. On a new device the alert alone grants no access. [Review 17](../docs/design/reviews/17-way-back-design.md) covers the shared-device trade-off.

## Rules, skills and agents

- [CLAUDE.md](../CLAUDE.md) and the [design spec](../docs/design/backstop.md) kept the important rules in view across sessions. In particular, never acknowledge before commit and never translate “accepted” into “fulfilled.”
- I used the [elephant and goldfish setup](../docs/agents/). The main session kept the context. Fresh agents reviewed the design, code and first-use experience without the main session’s explanation.
- One agent wrote tests from the spec while another implemented the delivery engine. That gave the tests an independent expectation of what a failure should do.
- [AGENTS.md](../AGENTS.md) directs Codex to the installed Next.js guides. The security review covered private links, secrets, request limits and database connections. I also used AI to check these notes and edit the submission drafts.

## Tools and models

Claude in the Claude app and Claude Code, including Opus 5.6, Sonnet and Haiku. GPT Astra and OpenAI Codex for the second plan, implementation, review and regression checks. Claude’s research tool for webhook providers and existing products. Vercel, Supabase and Railway connectors for deployment work.

## Paxel

I skipped Paxel because it requires Docker and I didn’t have enough free disk space to install and run it. I’m taking the assignment’s raw-session option. I don’t have a Paxel score or finding to comment on.
