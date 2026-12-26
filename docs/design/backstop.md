# Backstop: design specification

Status: built on 23 December 2026. The following corrections from [functional QA](reviews/06-functional-qa.md) take precedence over the original examples.

### Recovery rules, December 24

- A rejection stays unresolved across retries until the app accepts it. A rejected manual copy after an earlier acceptance is shown on that app's row, and never puts the customer back on the outstanding list or takes over the headline: nothing is needed from her. All further resends of an accepted copy require confirmation.
- Send all uses a snapshot of the rejected deliveries and their attempts. Stale submissions cannot retry new failures. An explicit resend starts a new generation. A late success only settles its own generation.
- Use a current rejection's status and response together. Show when messages are suppressed or exhausted. During recovery, distinguish retries in progress from new requests for intervention. Count late arrivals over 7 days and report hold duration separately.
- Keep the longest active rate-limit deadline even for manual retries. A paused worker means queued, with no immediate retry actions. Retry transient page errors automatically, never more than about 10 seconds apart.
- Unrouted events stay visible until an operator explicitly backfills them. The operator can change a URL or rotate a source secret without losing the existing identity. Reserve practice capacity atomically on insertion and return it on reset or deletion.
- Match historical columns by app ID, show payloads laid out in lines with every number exactly as sent, and allow paging back through every attempt. The last chosen Practice mode wins even during rapid keyboard changes.
Requirement IDs (P1, T2, ...) number the points of the assignment. That list isn't published. The schedule is in [PLAN.md](../PLAN.md). Why this draft differs from draft 3 is in [review 05](reviews/05-astra-plan.md).

Part 1 says what we are building and how it must behave. Part 2 says how.
Where this document and the code disagree, one of them is a bug.

---

### Pass 2 recovery and access rules

These rules take precedence over the older examples below.

- Sending or dismissing one copy checks the state, generation and last try shown when the action began. A stale action changes nothing. Both bulk send buttons queue at most the oldest 1,000 rejections per press. The Now button invalidates its snapshot after each batch.
- A matching signature clears the active setup problem. Now still lists recent refused requests for 24 hours, including unsupported compression. The list is not an alarm: a stranger can send one forged request, and nobody could clear a red headline about it. The sentence leads with a refusal only while that sender has had no good request since, as wrong signatures always did. A Custom idempotency key can only be reused with identical bytes. Different bytes return 409.
- Practice content still has a 5 MiB store limit and a 50 MiB visitor limit. The shared budget reserves another 4 KiB per event for deliveries, attempts and indexes and admits at most 50,000 events. This is an estimate. Repeated attempts can outgrow it, so monitor actual database usage.
- Only practice stores reveal signing secrets in Connect. Real app secrets are issued by the operator. Alert messages carry no workspace link, because it is the only key. They begin with "Backstop" and the workspace's name, and end with a link that opens the workspace only on a device that has opened it before (section 14, "The way back"). Remote database connections verify the hostname and certificate chain.
- The slow practice app succeeds after eight seconds. Timeout mode waits beyond the worker deadline. Simulations report their individual intake results.

### Pass 2 rollout

- Run migrations 013 and 014 before rolling out the matching worker and site. 013 waits for events that are being saved and lets none start until it is done. If it reports a deadlock, nothing was changed: run it again. Older workers can still put the workspace link in messages, so stop them during cutover. Reload open tabs before replaying. Old single-delivery actions lack a version and will be refused. A Custom key conflict now returns 409.
- Verify remote database access from the migration runner, web host and worker. Use the provider's DNS hostname. Supabase's public roots are in the code and are used only for its own addresses, so it needs no setting. If another provider's issuer is outside Node's trust store, supply the provider CA in `DATABASE_CA_CERT` on each affected runtime, in PEM format with real line breaks or literal `\n`. URL SSL options no longer override certificate verification. Keep private keys out of this setting.
- The operator controls real destinations. Check existing endpoints before rollout. Use only trusted public HTTPS hostnames. Block private networks and metadata destinations at worker egress. The CLI catches obvious host and address mistakes, but cannot enforce where DNS points later. Redirects are never followed.
- After rollout, check the worker heartbeat and run the full practice story against the matching release. Watch actual disk space as well as admission counts. More than 40,000 practice events or 240 MiB reserved shortens the idle retention period to a day. Only practice stores expire.
- Copying a follow-up list is all or nothing. Above 10,000 people or a 4 MiB JSON response, the operator gets a visible error and can review smaller groups in Events.

# Part 1. Feature specification

## 1. The problem

Riya is one of three engineers at a small online store. Stripe, Shopify and GitHub each tell her server about events by sending it an HTTP request (a webhook). Her server was down for 20 minutes. The next morning a customer who had paid wrote in to ask where the order was. Next month she adds two more senders and a second app that needs the same events.

When she opens Backstop she needs three answers:

1. What went wrong, and is it over?
2. Which customers might still need help?
3. What can I safely do now?

The senders make it worse by failing differently: Stripe retries for up to three days, Shopify 8 times over 4 hours, GitHub not at all. Sources are in [findings.md](../research/findings.md).

## 2. What Backstop is

An always-on address between the senders and Riya's apps. It saves each event before it says "received", delivers a copy to each app, keeps trying while an app is down, and tells her which customers to follow up.

| Word | Meaning |
|---|---|
| Source | A sender with its own receiving address: Stripe, Shopify, GitHub or Custom |
| Event | One thing that happened, stored once, however many times the sender repeats it |
| App | A place Riya wants events to go, such as "Orders app" |
| Delivery | One event on its way to one app. There is exactly one per event and app, ever |
| Attempt | One HTTP request for a delivery, and what came back. A delivery can have many |
| Lane | All deliveries for one app. Lanes never share capacity |
| Hold | The lane has stopped sending because the app isn't accepting anything |
| Probe | One real delivery sent during a hold to see if the app is back |
| Needs you | A delivery the app looked at and turned down. We stop until Riya acts |
| Workspace | A private set of sources, apps and events. Each visitor gets a practice one |

## 3. What it must do

| Need | Behaviour |
|---|---|
| P1 Nothing goes missing | A 2xx is sent only after the event and all its deliveries are saved. If they can't be saved the sender gets 503, never a false 200 |
| P2 Short outages heal alone | Temporary failures are retried for as long as it takes. No event is ever given up on because an app was down |
| P3 Know when she is needed | A card with a cause and a next step, and one message to an address she sets, under the rules in 5.4 |
| P4 See what happened | Each event has a timeline: arrival, each app, each attempt with status, duration and the start of the response |
| P5 Get events back | "Send again" for one event, "Send all again" for everything an app turned down. Pressing twice sends once |
| P6 Several apps | One delivery per app, one lane per app |
| P7 Try it with no setup | A practice panel sends samples and bursts, and makes each practice app work, fail, answer slowly or turn events down |
| P8 The extra | A follow-up list: the customers and orders that may still need help |
| P11 Room to grow | One command adds a source or an app |

### Left out, and why

| Left out | Reason |
|---|---|
| Login, teams, billing | The brief allows it. A private workspace link stands in for login |
| Fetching missed events from Stripe, Shopify or GitHub | Needs real accounts, and only made-up data is allowed. First thing to build next. The product says plainly that it can only account for events that reached it |
| Adding apps from the page | Anyone could then make our server call any address. The person who runs Backstop adds them with a command |
| Choosing which event types go to which app | Every app gets every event. Next after fetching |
| Money totals | Stripe and Shopify describe the same purchase, so adding them up misleads. The list names orders instead |
| Guaranteed order | The senders don't guarantee it. Developers are told to fetch current state when order matters |
| Editing a payload | Changing a payment event by hand is dangerous |
| Keeping requests whose signature is wrong | We count them and tell Riya. Stripe and Shopify will retry; GitHub's can be redelivered from GitHub |

## 4. Screens

Two screens, an event page and one panel.

**Now.** The sentence. Cards that need her. One row per app, with its state and next try. The follow-up list.

A row never sounds better than the sentence. While an app has an open refusing or overdue alert, its row says "1 event safe here", with its last answer and the next try, and not "on the way". A refusal is an alert after two answers, but a hold needs two different events (5.3), so one event alone gives the first without the second.

**Events.** Newest first, 50 at a time. Filter by app, state ("Accepted late" is one of them, and means the same as in section 6: in the last 7 days) and when an event **arrived** here (`received_at`), which is not when it was delivered or failed. Search by customer name, email, order or event id, because Riya's morning starts with a customer's name. Times are picked in her own time zone. The address keeps the exact moment, so a link means the same to someone elsewhere. "To 09:20" means before 09:21, so nothing in the last minute is dropped. A time without a zone is refused, never taken for UTC. When clocks go back, the repeated hour means its first pass. With one app and Needs you chosen, the page offers to send exactly these events again.

**Event.** A readable summary, one timeline per app with the last 100 attempts and a count of all, the payload (fetched only when opened, with size, copy and wrap), the headers. "Send again" per app. While the event waits, "Try Orders app now": it does what "Try now" does on Now, for everything that app is waiting for, so it names the app and not the event.

**Names come from outside.** A customer's name may be written from right to left, or be 300 letters long. It keeps its own direction without moving the order number beside it, and takes at most 3 lines.

**Practice panel.** Reachable from every screen. A side panel on a laptop; a half-height sheet on a phone, so the sentence stays visible and is seen to change. Its second page, "Use your own script", holds the receiving addresses, a `curl` example, and how an app should check signatures and ignore repeats.

### The sentence

Show the first line that is true:

| When | Text |
|---|---|
| Worker not heard from for 20 s | Deliveries are paused on our side. New events are still being saved and will go out when this clears. |
| An app is refusing | Orders app is answering 401 Unauthorized. 12 events are safe here. Check its signing secret. We'll carry on by ourselves once it accepts one. <br>If its latest answer is something else: Orders app was answering 401 Unauthorized. Now it answers 503 Service Unavailable. |
| Undelivered for over 30 minutes | 212 events are overdue for Orders app. The oldest has waited 34 minutes. They're safe here and we keep trying. It needs a look. <br>Newer events aren't counted as overdue: All 230 events still on the way are safe here. |
| An app turned events down | Orders app turned down 3 events with 422. Fix the cause, then send them again. |
| A practice store had no room, in the last hour | We turned an event away at 09:12: there was no room for it. This practice store has too little room left. Press "Start over" on the Practice panel to empty it. <br>Two other limits have their own advice: all of one visitor's stores together, and everyone's. |
| Requests we turned away | 6 requests to your Stripe address had a signature that doesn't match. We turned them away. If you changed the secret at Stripe, whoever runs Backstop has to change it here too. <br>In a practice store, where secrets are made up: where to copy it from. <br>or: 1 request to your GitHub address was over 4 MB, so we couldn't keep it. Look for it in GitHub's own list of deliveries. <br>Custom has no such list: Whatever sent it was told so (413). <br>or, until that sender gets one through: Shopify sent a compressed request at 09:12, so we refused it. We keep the exact bytes, and your apps couldn't read those. Have it sent again without compression. |
| A lane is held | Orders app isn't accepting events (503). 37 are safe here and will go out when it's back. You don't need to do anything. |
| Undelivered events, nothing wrong yet | 4 events on their way to Orders app. Next try in 8 s. |
| Held in the last 7 days, now clear | Orders app is back. Deliveries were on hold from 02:14 to 02:34. 37 events waited and were accepted late. (Under 2 minutes: "for 22 seconds". Not if its last answer was a no) <br>Late events that this hold didn't delay are counted apart: 8 events waited and were accepted late. 100 others were accepted late at other times in the last 7 days. <br>If events were in trouble after it and are accepted by now, those go first: Everything has arrived. 100 events reached Orders app late. Before that, deliveries were on hold for 22 seconds. 8 events waited and were accepted late. <br>In trouble means that, since the hold ended, the event was turned down, or refused twice, or that it took over 30 minutes: what would have raised an alert. One failed try isn't. Events that waited for the hold count as those, whatever happened to them afterwards. <br>If nothing that waited was accepted, only the total for 7 days is given. |
| Something arrived late in the last 7 days, with no hold | Everything has arrived. 1 event reached Orders app late. |
| No events yet | Nothing has arrived yet. **[Send a sample payment]** |
| Everything delivered | All quiet. 214 events in the last 24 hours, all accepted. <br>If some were dismissed, by her or with a removed app: 214 events in the last 24 hours. 3 were marked as handled, and the rest were accepted. |

The advice for a refusing app follows the status. 401 and 403: check its signing secret. 402: its host has switched it off, so check the plan and the bill there. 404, 405, 410 and 421: check its address, or whether it is running. 3xx: it has moved; use its new address.

**When Backstop itself was the problem.** While our own database can't be reached, senders hear 503 and nothing can be written down, not even that. So the worker notes it once the database answers again, and Now says for 3 days: "Something may be missing. Backstop couldn't reach its own database from 09:00 to 09:20, so senders may have been refused. Stripe tries again by itself for days, and Shopify for about 4 hours. GitHub doesn't: resend from its list of recent deliveries." 3 days, because GitHub lets nobody resend anything older. The part about GitHub shows only in a real workspace that has it.

- It is the worker's view. The site may have fared better or worse, so it says "may".
- Only from a minute on, by the database's clock, and as long as the worker could tell. If the worker was restarted in the middle, the note starts there. If the worker itself was off, there is no note.
- It opens no alert and sends no message.

A held app that the sentence isn't about gets a line of its own below, under "Also on hold". Not under "Also needs you": it doesn't.

"Waited" follows the same condition as the message about an ended hold (5.4): in line before that hold ended, and not settled before it began. The sentence names only the latest hold, so it counts only that one's. A message about two holds counts both.

The record of a healed outage stays 7 days, or until the store is emptied. Riya may open this the morning after, or after a weekend, and it is what tells her whom to write to. "All quiet" is never said while there is a late event in it.

With several apps in the same state, name the one that has been in it longest and add "and 1 other app". "All accepted" may only be shown when nothing is undelivered. The next try is `next_probe_at` for a held app, otherwise the later of the earliest `next_try_at` and `resume_after`. When that is now or past, say "Sending now" instead of a countdown.

### While things load, and when they fail

Senders choose what is in an event, so no content may break a page. The payload preview stops at 300,000 characters and indents at most 50 levels, because nesting 20,000 deep would otherwise turn 40 KB into more text than a browser can hold.

| Situation | What shows |
|---|---|
| First load | Ruled empty lines in the final layout, no spinner |
| Refresh | Old data stays. Nothing flickers |
| Refresh fails | "Can't reach Backstop. This is how things stood at 08:41. Trying again." Old data stays |
| The browser is offline | "You're offline. This is how things stood at 08:41. It updates by itself when you're back." At once: a browser that is offline stops asking, so no refresh ever fails. The line stays at the top while the page scrolls, and links do nothing until then: "Pages open again then too." They would lead to the browser's own error page |
| Any button | Disabled with its own progress text ("Sending 100: 40 of 100"). If the button is gone afterwards, the keyboard focus goes to what it changed: the sentence, or the app on the event page |
| A question ("Not yet", "Leave it") | The safe answer has the focus, and `Esc` gives it. The question stays while the page refreshes |
| No results | "No event matches 'priya'. Search covers customer, order and event id." <br>With a state, an app or a time chosen as well: "No event matches 'priya' with these filters. It may be here without them." The button is then "Search all events", and keeps the search. She came with a customer's name, and must not conclude that nothing arrived |
| One page breaks | "This page couldn't be shown." The header, the other pages and the practice panel keep working. "Load it again" reloads the page, and there are links to the others |
| Unknown workspace link | "This workspace doesn't exist or was cleared. Start a new one." |

## 5. When an app misbehaves

The heart of the product. Every number that decides when a delivery is tried or a lane is held lives in `lib/engine/policy.ts`, as pure functions. Others, such as how often a page refreshes, stay where they are used.

**The idea: an app that is down is never the event's fault.** We only stop trying when the app itself has read an event and turned it down.

### 5.1 Reading an answer

| Result | Answer from the app | What we do |
|---|---|---|
| **Accepted** | 2xx within 10 s | Done |
| **Slow down** | 429 | The whole lane waits for `Retry-After` (seconds, rounded up, or a date, compared with the database's clock), at most 1 hour. 30 s without one, or with one we can't read. Not a failure |
| **Turned down** | 400, 409, 413, 415, 422 and any other 4xx not named here | "Needs you" at once. Trying the same thing again won't help. The app is up |
| **Refusing** | 401, 402, 403, 404, 405, 410, 421, any 3xx | The app or its address is set up wrong, or a host is answering in its place. Keep the event and keep trying |
| **Trouble** | 5xx, 408, 423, 425, 499, timeout, connection, DNS or TLS failure | Keep trying |

**Four 4xx codes that aren't about the event.** 402 is what a host such as Vercel answers for a site it has switched off. 421 means the request reached a server that doesn't serve this address. 423 is a lock, and locks end. 499 is a proxy saying the connection closed before the app answered. In none of them has the app read the event and turned it down, so we don't stop.

**409 right after a try with no answer** means "later", not "no". The app is probably still working on the copy that timed out, or has already finished with it. So we try again by 5.2, up to 3 times, and only then ask her. It shows the app is up, so it never starts a hold. The app can tell it is the same event by `webhook-id`. A 409 after any other answer is turned down.

"Failure" below means refusing or trouble. Redirects are not followed.

### 5.2 Trying again

After a failure wait 5 s, 15 s, 30 s, then 60 s between tries until it has waited 30 minutes, then 5 minutes. Each wait changes at random by up to 20%. There is no last try.

### 5.3 Holding a lane

**Start.** 3 failures in a row across the lane, from at least 2 different events. One event that always fails must not hold up a healthy app.

**During.** Only probes are sent, one at a time: every 10 s in the first minute, every 30 s until 5 minutes, then every 60 s. A probe is the waiting delivery tried longest ago, never-tried first. "Try now" sends one at once. The page counts down to the next.

**End.** Any answer that shows the app is up: accepted or turned down. Everything waiting becomes due, oldest first. The hold also ends if nothing is left waiting.

**Pace.** At most 5 requests in flight and 10 started a second per app, always.

**Measured** in a simulation of these rules on a real Postgres ([review 05](reviews/05-astra-plan.md)):

| Situation | Result |
|---|---|
| App answers 503, or 404, for 20 minutes; 40 events | All 40 accepted, no clicks. 3 s after its return in this run; up to about 65 s if it returns just after a probe |
| The same, one event | Accepted 67 s after its return. "Try now" does it at once |
| Down for 24 hours, 40 events | All 40 accepted within a minute |
| One event always answers 500, a good one every 5 minutes | Good ones aren't delayed. The bad one shows as overdue after 30 minutes |
| App accepts one event, dies for 10 minutes, repeats, 40 waiting, 6 hours | 35 accepted, 5 still waiting, none given up on |

### 5.4 When Riya is needed

| Alert | Opens | Closes |
|---|---|---|
| Refusing | An app's last two answers were both "refusing" | It accepts an event or turns one down. A timeout, a 5xx or a 429 proves nothing about a wrong secret or address, so the alert stays |
| Turned down | Any delivery "needs you" that the app never accepted | None left |
| Overdue | Any delivery still undelivered after 30 minutes, whatever the reason | None left |
| Signatures | A source refused a signature in the last 24 hours, and has had no good request since | A good request arrives, or 24 hours pass |
| Too large | A source refused a request for its size in the last 24 hours | 24 hours pass. A later good request doesn't bring the lost one back |

Each card says what we know, what to do, and has the button for it. For events turned down it also shows the app's own reason, taken from its answer: "Fix the cause" is no help without it. One message goes out when an alert opens and one when it closes. The one about events turned down waits 15 seconds first: a bad release turns down one event after another, and "2 events" would be old before she has read it. A failed message never holds up deliveries. It is tried again every minute for an hour, counted from its first failure. Time an all-clear spends waiting doesn't count.

**The last message must not leave her believing something false.** An app that goes wrong, recovers and goes wrong again within the hour would otherwise end on "has stopped answering 401". Five rules, for each app and alert:

- An opening waits if another went out in the last hour, **unless an all-clear has followed that one**, or, for a refusing app, she has dismissed everything it was waiting for. A relapse is news.
- **An opening about events turned down doesn't wait once the earlier alert has closed**, whether or not its all-clear went out. That alert closes when she sends the events again and they are accepted, or when she handles them. Either way she believes it is dealt with, and the all-clear may be waiting its own hour, so silence would leave her wrong. It can't fill her phone: each message needs a press of hers first. While the alert is open, the count must double as below.
- An all-clear waits until an hour after the last one, so an app that goes back and forth all day can't fill her phone. If it is well again after a relapse, she hears so up to an hour late. Being told too late that it is well does less harm than being told wrongly.
- An all-clear never goes out while the same alert is open again. If that one was mentioned too, its own all-clear is enough. For a refusing app the latest answer must also be a yes or a no to an event: one 401 raises no alert, but it is no all-clear either.
- The signatures all-clear needs proof: a good request after the last bad one. If 24 hours pass with neither, the message says that instead, because a wrong secret and a quiet day look the same from here.

**An open alert speaks up again when things get worse.** One old event that nobody dealt with must not hide fifty new ones. So a message goes out again once the count has at least doubled since the last one and an hour has passed. If the count has fallen in between, the lowest point is what must double. The same rule brings back a message we had given up on. Overdue alerts count only the events that are overdue, so ordinary traffic beside one stuck event doesn't set it off.

"Nothing is overdue any more" also says how many events the app turned down, because an app can come back only to say no. Practice workspaces send theirs, as a real request, to a built-in inbox shown in the Practice panel.

A hold is recorded in the same table so the page can say "down from 02:14 to 02:34", but a hold alone asks nothing of her: `held` rows make no card, and nothing is sent while one lasts.

**A hold of 5 minutes or more is told once, when it is over.** Otherwise the 20-minute outage in the brief would end without a word, and she would only learn whom to write to by opening the page. "Orders app is back. It was on hold for 20 minutes. All 40 events that waited are accepted now. 12 customers were affected: they are on the follow-up list."

- It counts the events that waited while the app was on hold, also one she has sent again since. Not what she handled herself, and not what was turned down before. One exception: an event that had never been answered, that she handled before the hold and sent again right after it, counts as well.
- It goes out once all of them are settled, or 10 minutes after the hold ended, and then says how many are still on their way. Never while the app is on hold again, or refuses.
- It says "is back" only if that is still so. If the app has given newer events no answer and taken nothing since, but isn't on hold yet, it says "Orders app was on hold for 20 minutes. … It isn't taking 2 newer events, and we keep trying."
- At most one an hour for each app. Holds that end in between are told together: "It was on hold 3 times, 41 minutes in all."
- Customers are counted as in section 6, and only for apps they notice.
- If an outage lasted over 30 minutes she gets this as well as "Nothing is overdue any more". That one says it is over. This one says whom it touched.
- A hold that ended over 3 hours ago isn't news. It stays on Now, and so does everything in the message. So if it can't be sent, it is tried for an hour like any other, and the page doesn't mention that it failed.

**A message address that hangs holds up nobody else.** Each message is sent by itself, with its own 10 s, and the next ones are chosen meanwhile, in every round that looks for messages (section 13).

### 5.5 Sending again

| Button | Acts on |
|---|---|
| **Send again**, one event to one app | A delivery that needs her. Also an accepted one, after "Orders app already accepted this. It may act on it twice." |
| **Send all again**, per app | The oldest 1,000 deliveries that need her for that app |
| **Send these again**, on Events with one app and Needs you chosen | The part of that list which the search and the times match, on every page. The oldest 1,000 at most |
| **I've handled this**, one event to one app | A delivery that needs her, or one still waiting. It becomes `dismissed`: we stop sending it |
| **I've handled these**, per app | Every delivery that needed her for that app when she pressed it |
| **Try now**, on a held or waiting app | Sends a probe at once, or makes waiting deliveries due. Off while the app has asked us to wait (429) |

**Why she can dismiss.** If she fixes an order by hand, its event would otherwise keep the headline red for ever. "Never give up on an event" binds us, not her. So both buttons ask first. Dismissing keeps every try on record, takes the event out of the headline, the counts, the alerts and the follow-up list, and "Send again" undoes it. It is refused while the event is being sent, because the app may be about to say yes. If a late yes arrives anyway, the event becomes accepted, since the app has it. An extra copy of something already accepted goes back to accepted. When nothing is left waiting for a refusing app, that alert closes too, with no message: she did it herself. A hold with nothing left behind it ends without a record, because the app never came back.

The answer shows the number actually put back in line. A delivery being sent right now is left alone. The second of two presses finds nothing to do.

**An app that is gone for good is removed by the operator**, with `remove-app`. Without `--yes` it only says how many events wait for it. Under the lane's lock, everything that waits or needs her becomes `dismissed`, its alerts close without a message, and the app is marked as removed. It gets no new events, and is no longer among the apps on Now or in Connect. Nothing is deleted: each event's page keeps every try, without buttons, and says "Never accepted" where that is so. Customers whose events it took late stay on the follow-up list for their 7 days: that happened to them. An answer that still comes in counts. If something is being sent to it at that moment, nothing happens and the command says to try again. Not undone by a command: add the app again, as a new one.

**`backfill` puts events in line in the order they arrived**, so the first order of the day is also the first the app hears of.

**What "Send these again" covers.** Deliveries in state `needs_you` that the app never accepted. An app gets there by answering 4xx, except 408, 423, 425, 429 and 499, which mean later, and 401, 402, 403, 404, 405, 410 and 421, which mean it is set up wrong. A 409 gets there too, but after a try that got no answer only once it has been tried 3 more times. Everything else is left alone: `accepted`, `dismissed`, `waiting`, `sending`, and an extra copy that failed after an earlier yes.

**New failures while she reads.** The page gets the count together with the moment the newest of them was turned down, and the button gives that moment back. Those moments are taken while the lane is locked, so nothing unseen can have an earlier one. What was turned down later isn't sent, and doesn't stop the press either. Otherwise "from 09:00, no end" could never be sent while the app is still turning things down. "I've handled these" works the same way. Its question stays open if another event is turned down meanwhile, still about the ones she saw, and leaves the new one alone. "Send all again" on Now is stricter: if anything new was turned down, it sends nothing and asks her to look again.

**Why at most 1,000.** A lane sends the oldest first, and these are older than a payment arriving now. They should be: those customers have waited longer. But at 10 a second, 1,000 hold up the new payment for 100 seconds, and for nearly 7 minutes if the app needs 2 seconds for each. The button then says "Send the oldest 1,000 of 3,200", and she can press again for the next ones. On Events, if two people press at once, the second press takes those next ones too. On Now it finds nothing and asks her to look again, because the first press used up what she saw. No event goes twice. Putting them back in line takes under 100 ms with 50,000 events, and receiving doesn't wait for it.

**Sending many again covers only events the app never accepted.** Those Backstop knows about. An accepted one can be sent again by itself, after a warning. Section 5.6 says why, and what would be needed for more.

### 5.6 When an app accepted events and then lost them

**Designed, not built.** An app answers 200, then its database is restored from last night's backup. Every order since is gone, and Backstop shows them all as accepted.

**Why there is no "send this hour again".** Backstop knows the app said yes. It doesn't know which orders are missing. If 3 of 400 were lost, sending the hour again gives the app 397 events twice, and everything depends on it ignoring repeats. We also tried it on the engine as it is:

| What happened | Why |
|---|---|
| 1,000 old copies went out before a payment that had just arrived | A lane sends the oldest first |
| Three failed copies put a healthy app on hold | A copy put back in line counts like any other delivery |

#### Inverted reconciliation: the app says what it is missing

Usually the side that sent compares lists and guesses. Here the side that lost something does, because only it can know.

1. **Backstop exports what it believes.** For one app and a stretch of time, a page at a time: `event_id`, `delivery_id`, `accepted_at` and `type`. No bodies and no customers, so the list can be handed around.
2. **The newest few minutes are left out.** An app may answer 200 and finish writing a moment later. Without that grace, orders still being written would look lost.
3. **The app compares the ids with its own database** and posts back only those it doesn't have. This needs it to store `webhook-id` with each order. An id this app never accepted is refused.
4. **Those ids become one batch.** The post carries a key of the caller's choice. The same key again gives the same batch, so a post that is repeated after a timeout does no harm. Losing the same orders a second time takes a new key.

It makes repeats rare. It doesn't rule them out: an order can turn up between the comparison and the replay. So the app's own handler must still ignore a `webhook-id` it already has.

#### Paced replay: `replay_batches` and a cursor

```sql
create table replay_batches (
  id          uuid primary key default gen_random_uuid(),
  app_id      uuid not null references apps on delete cascade,
  request_key text not null,                -- chosen by whoever posts the list, new for each loss
  state       text not null default 'running' check (state in ('running', 'paused', 'done', 'stopped')),
  position    integer not null default 0,   -- the cursor: the last item with an answer
  resume_at   timestamptz not null default now(),
  total       integer not null,
  created_at  timestamptz not null default now(),
  finished_at timestamptz,
  closed_at   timestamptz,                  -- she has seen how it ended
  unique (app_id, request_key)
);
create unique index on replay_batches (app_id) where state in ('running', 'paused');  -- one at a time; a second list gets a 409 with the first one's progress

create table replay_items (
  batch_id    uuid not null references replay_batches on delete cascade,
  position    integer not null,             -- oldest event first
  delivery_id uuid not null references deliveries on delete cascade,
  outcome     text check (outcome in ('succeeded', 'already_there', 'failed')),  -- null: not answered yet
  primary key (batch_id, position),
  unique (batch_id, delivery_id)
);
-- attempts.kind also allows 'replay'
```

- **The delivery stays `accepted`.** So a copy can't start a hold, open an alert about new events, or put a customer back on the follow-up list.
- **A failed replay is never silent.** Every try is added to the event's timeline as an attempt of kind `replay`, and each item keeps its outcome. The batch has its own card: "340 to send again: 212 succeeded, 2 failed, 126 to go". It says so when it is paused. She can stop it, which leaves the rest unsent and says how many. It goes away when she closes it, and closing one with failures asks first, as "I've handled these" does.
- **New events go first.** The worker takes the next item only when the app has nothing due or being sent, isn't on hold, and hasn't asked us to wait (`apps.resume_after`). A 429 to a copy sets that time too, because the app means all of our requests. An event that is waiting for its next try, minutes away, doesn't block the batch.
- **It has its own limit too:** one copy at a time, and at most 2 a second. A 429, a 5xx, a timeout or a refusal pauses the batch, for as long as the app asked or for growing waits, and then tries the same item again. So do 408 and 425, as everywhere else. A 409 most likely means the order turned up meanwhile, and is marked `already_there`. Any other 4xx marks the item failed. After those two the batch goes on.

**What this doesn't solve.**

| Limit | What it means |
|---|---|
| Letting new events go first doesn't protect the app | An idle lane says nothing about how much the app can take. Copies alone can bring on a 429, which is why the batch needs its own rate and its own pause |
| A batch can starve | An app that is never idle never gets to the copies. The card must show that nothing is moving. Giving copies one start in twenty would fix it, and would slow new events by as much |
| At least once, not exactly once | The cursor moves only after the answer is written down. If the worker dies between sending and writing, that item is sent again. The other order could skip one, which is worse |

**What was tried.** Choosing the next item only when the lane is empty, on the real tables with the real `claim`: no copy went out between three new events, no alert opened, and every delivery stayed accepted. Not tried: the export, the pace, pausing, or a crash in the middle.

**Why not now.** `finish` settles a delivery that is `sending`. A replay needs its own way to finish that leaves the delivery alone, two tables, three routes and a card, and it only helps once an app can say what it is missing. Until then, one event can be sent again by itself.

## 6. The follow-up list

Customers Riya may need to write to.

- **Who is on it.** For apps marked "customers notice when this is down": every delivery that is undelivered or needs her and wasn't dismissed, whatever its age, if it is **delayed** or has waited over 60 s; and every one accepted in the last 7 days that was delayed or took over 60 s. A delivery is delayed once it has failed, or has been waiting while its lane was held.
- **One line per person**, by email address ignoring case, across Stripe and Shopify: name, order references, and the worst state among their events: "Turned down, 422", "Trying again", "Waiting" if nothing was tried yet, or "Accepted 08:41".
- The order numbers beside it are the ones in that state. Another order of theirs has its own: "#4279 turned down, 422", and below it "#5756 accepted late". Those still outstanding come first. The heading counts them: "2 customers are still waiting. For 9 more, Orders app accepted the event late." It doesn't say "need help", because during a short outage Riya is told to do nothing.
- **No email in the event?** Then the line shows what there is: the name, the order number, and "No email in the event". Those with the same order number from the same sender share a line. We don't match them to a person with an email by order number, because two senders can both have an order 1042.
- We read customers from Stripe payments and checkouts and from Shopify orders, and the page says so.
- Events with no customer in them are one line at the end: "4 delayed events with no customer we could read."
- **Copy** takes everyone on the list: name, email, order and state, those still outstanding first. For late ones the state says when the event was accepted, with the date, in her own time zone. An apology is written to them too. If the browser refuses to copy, the text appears in a box to copy by hand.
- It says what it knows and no more: "Accepted means Orders app answered 2xx. It doesn't prove the order was made. This covers events that reached Backstop."

**Why this one.** The brief already asks how many customers were affected. A number doesn't tell Riya whom to write to, and that is what she does next. Other tools can show a payload field in a list; as far as we found, none turns an outage into a list of people with a state for each. That is a belief to test, not a fact.

**Rejected:** noticing that a sender has gone silent (would catch a deleted Shopify subscription, but needs days of traffic to be honest); checking Stripe's own list for events we never saw (the most valuable, but needs real accounts); money lost (easy to get wrong, and not her question); warning when a payload's shape changes (useful, but not this morning).

## 7. Trying it without a server

The first page has one button, "Open a practice store". It creates a workspace and goes to `/w/<token>`, with four sources and two practice apps: Orders app (customers notice) and Analytics app (they don't). Every event goes to both.

| Control | Effect |
|---|---|
| **Simulate an outage** | Orders app answers 503 for 20 real seconds while 8 events arrive. Everything is accepted within about 10 s of its return. Single samples can be sent meanwhile |
| Send one | Payment succeeded, checkout completed, order updated, push. One push is about 40 KB |
| Send 100 in 10 seconds | Then "100 sent, 100 saved, 0 missing", counted in the database. It goes on when the panel is closed, and the panel still says it when it is opened again. A question that was open, and a secret on show, are gone by then |
| Orders app / Analytics app | Working · Failing (503) · Slow (8 s, then accepts) · Turning events down (422) · Refusing (401) |
| Start over | Asks first, then empties the workspace |

Under the switches, say what will happen: "Now send something. We keep trying until you switch it back, or it recovers by itself after 45 minutes. You're told if an event has waited 30." For 422: "Now send something. It will need you, and you can send it again."

A mode ends by itself 45 minutes after it was set, so nothing keeps failing after a visitor leaves. Not 30: "overdue" begins then, and nobody could have seen it.

The first sample with a customer in it is Kavya Shah's order #1042, because the front page tells her story.

100 events at once work once every 30 seconds for each store. A second press sooner says how long to wait. Samples are real signed requests to the same public addresses real senders use. The Custom source takes any JSON without a signature. All names are made up.

## 8. Look and feel

**The idea: a carbon-copy docket.** A delivery firm's form is filled in once and each party gets a coloured copy. That is what Backstop does: one event, a copy for each app, and a stamp when it is accepted.

- The event is the white copy. Orders app's copies are canary, Analytics app's are pink. An app's colour is a small tab or edge on a white row, never a full background: a pink row reads as an error, and nothing may compete with the mark that says the state. Only the picture on the front page fills whole sheets.
- Form lines and small field labels, as on a printed form. The follow-up list is the centrepiece: one ruled line per person, stamped with a time when their event is accepted.
- The sentence is by far the largest thing on the screen. The next safe action is the only filled button.
- Type: Archivo for everything, its condensed width for field labels, Spline Sans Mono for ids, times and payloads. Tabular figures.
- State always has a word and a shape: accepted (stamp outline), waiting (open circle), held (two bars), needs you (solid square).
- Motion only when state changes: the stamp lands in 150 ms. None under `prefers-reduced-motion`.
- No gradients, glows, emoji, stat-card grids or component library defaults.
- Phone: one column, sentence then cards, targets at least 44 px. Keyboard: everything reachable by Tab in reading order, `/` to search except while a field has the focus, `Esc` to close, focus always visible. The words in the header never break, down to 320 px.

| Use | Colour | Contrast on page |
|---|---|---|
| Page | `#EDF1EF` | |
| White, canary, pink copies | `#FFFFFF` `#FBEFB4` `#F8D9DC` | |
| Ink | `#16211E` | 14.5 |
| Quiet text | `#4E5C57` | 6.2 |
| Form lines and control borders | `#6F827B` | 3.6, enough for lines, not for text |
| Accepted | `#17603E` | 6.6 |
| Waiting, held | `#744600` | 7.0 |
| Needs you | `#A81E1A` | 6.4 |
| Back again | `#1D4A9C` | 7.3 |

Sketch Now at 375 px and 1280 px, calm and mid-outage, before writing any page code. Keep a screenshot of the first version of each screen.

---

# Part 2. Implementation design

## 9. Shape

```mermaid
flowchart LR
  S[Stripe, Shopify, GitHub,<br/>Custom, Practice panel] -->|POST /in/:token| I[Receiving route<br/>Next.js on Vercel]
  I -->|one statement:<br/>event + one delivery per app| DB[(Postgres<br/>on Supabase)]
  I -->|2xx only after commit| S
  W[Delivery worker<br/>Node on Railway] -->|claim due deliveries| DB
  W -->|signed POST, 10 s limit| A[Orders app]
  W -->|signed POST, 10 s limit| B[Analytics app]
  W -->|alerts| M[Message address<br/>or practice inbox]
  W -->|result, lane, alert:<br/>one transaction| DB
  U[Pages, asking every 2 s] --> DB
```

Receiving never depends on the worker. If the worker is off, events are saved and wait.

| Part | Host | What matters |
|---|---|---|
| Pages, API, receiving, practice apps | Vercel Hobby | No sleep. Bodies up to 4.5 MB, functions up to 300 s. Its scheduled jobs run once a day, so retries can't live here |
| Database | Supabase free, as plain Postgres | 500 MB, two projects: live and test. Pauses after a quiet week, which a polling worker prevents. Vercel uses the transaction pooler (port 6543, no named prepared statements); the worker and migrations use the session pooler (5432). Turn off the Data API; we don't use it |
| Worker | Railway trial | A [one-time $5](https://docs.railway.com/pricing/free-trial) that expires after 30 days, with 1 GB of memory. Services then stop until the project moves to the Free or Hobby plan. It builds the `Dockerfile`. The pre-deploy command `node scripts/migrate.mjs` and 15 s of draining are set in the dashboard, not in `railway.json`: Railway stops reading that file on 1 January 2027, inside our 14 days. The trial restarts a crashed service at most 10 times, so the worker waits out database errors instead of exiting. Fallback: Hobby at $5 |

Put all three near each other: each delivery makes several database trips. TypeScript throughout. Runtime dependencies are the ones already in `package.json`. No ORM: SQL is in the open because it is the part worth explaining.

## 10. Files

```
app/                      pages and API routes
app/in/[token]/route.ts   receiving
lib/db.ts                 pool, transaction helper
lib/engine/policy.ts      every number and rule in section 5, pure functions
lib/engine/receive.ts     save event and deliveries
lib/engine/lane.ts        claim, finish, hold, send again
lib/engine/send.ts        signed request
lib/engine/alerts.ts      open and close
lib/engine/messages.ts    send messages about alerts
lib/sources/*.ts          per sender: verify, id, type, customer
lib/followup.ts           section 6
lib/now.ts, lib/events.ts what the pages read
lib/sentence.ts           the table in section 4, pure function
lib/practice/*.ts         payloads, burst, outage
worker/worker.ts          the loop; index.ts starts and stops it
scripts/operator.ts       add a workspace, source, app or message address
scripts/load.mjs          100 events against any Custom address
migrations/*.sql          numbered, applied by npm run migrate
```

## 11. Data model

Ten tables. Ids are `uuid`. Times are `timestamptz`, always set by the database clock. Deleting a workspace deletes everything under it.

| Table | Columns |
|---|---|
| `workspaces` | id, token (unique), name, practice (bool), visitor, alert_url, used_events, used_bytes, burst_at, refused_at and refused_why (the last event with no room), last_seen_at, created_at |
| `sources` | id, workspace_id, kind, name, token (unique), secret, last_good_at, bad_signatures, bad_signature_at, too_large, too_large_at |
| `apps` | id, workspace_id, name, url, signing_secret, colour, customers_notice, practice_mode, practice_until, held_at (null when not held), failures_in_a_row, next_probe_at, last_accepted_at, last_status, last_result, resume_after, removed_at |
| `events` | id, workspace_id, source_id, dedupe_key, type, received_at, headers (`jsonb`), body (`bytea`), size, repeat_count, customer_name, customer_email, order_ref. Unique (source_id, dedupe_key). Index (workspace_id, received_at desc) |
| `deliveries` | id, event_id, app_id, state (`waiting`, `sending`, `accepted`, `needs_you`, `dismissed`), tries, delayed, queued_at, last_failed_at, last_tried_at, next_try_at, next_kind (`first`, `retry`, `resend`), lease_token, lease_until, last_status, last_error, accepted_at, dismissed_at, created_at. Unique (event_id, app_id). Partial index (app_id, next_try_at) where state is `waiting` or `sending`. Index (app_id, state, accepted_at) |
| `attempts` | id, delivery_id, number, kind (`first`, `retry`, `probe`, `resend`), started_at, finished_at, duration_ms, status, result (`accepted`, `slow_down`, `turned_down`, `refusing`, `trouble`, `unknown`), error, response_start (`bytea`, 2 KB) |
| `alerts` | id, workspace_id, app_id, source_id, kind (`held`, `refusing`, `turned_down`, `overdue`, `signatures`, `too_large`), last_status, opened_at, closed_at, open_sent_at (the latest one), close_sent_at, told_count, next_send_at, send_error, first_failed_at. Partial unique index: one open per app and kind, and per source and kind |
| `inbox_messages` | id, workspace_id, text, received_at. The practice inbox |
| `worker_status` | one row: seen_at, practice_bytes |
| `gaps` | id, from_at, to_at. When the worker couldn't reach the database |

`tries` counts failures since the last hold ended or the event was sent again, and only sets the next wait. `delayed` never goes back to false, so a late event can be recognised the next morning. `queued_at` is when the event arrived or was last sent again. Every "how long has it waited" rule (the 60 s, the 30 minutes, the waits in 5.2) counts from it, so sending an old event again doesn't raise an alarm at once.

## 12. Receiving an event

1. Find the source by token. Unknown: 404.
2. Read the raw bytes. Over 4 MB: count it in `too_large`, answer 413. If `Content-Length` says so, without reading any of it. Otherwise reading stops at 4 MB, because that header may be missing or wrong. Vercel refuses above 4.5 MB before our code runs, and GitHub can send 25 MB: a known problem to list in the README.
3. Check the signature over the raw bytes, comparing in constant time. Bad: count it in `bad_signatures`, answer 401. Nothing is stored, so a forged request can't block the real event.
4. Work out the event's id: Stripe `id` in the body, Shopify `X-Shopify-Webhook-Id`, GitHub `X-GitHub-Delivery`, Custom `Idempotency-Key`. **With none, use a random key.** Never a hash of the body: two identical bodies can be two real events.
5. Read type, customer and order inside a try/catch. Remove NUL characters and broken surrogates from every value taken from outside, or Postgres refuses the row and the event is lost on every retry. Failing to understand an event must never stop it being saved.
6. Save in one call to the database function `save_event`, so that its locks never wait for the network (100 events at once, 40 ms away: 24 refused before, none after). It locks the workspace, then does this: insert the event; if it already exists, add 1 to `repeat_count`; if it is new, insert one delivery for each of the workspace's apps that wasn't removed (`delayed` if that app is held), add to the workspace's totals, and set the source's `last_good_at` and `bad_signatures` 0.
7. After it commits answer 200 with `{ id, repeat }`. The function gives up on its own work if it took over 3 s, so a timeout means nothing was saved. Any database error: 503.

A compressed body (`Content-Encoding`) is refused with 415, whoever sends it. Stripe, Shopify and GitHub never compress. We pass on the bytes as they came and not that header, so an app would get something it can't read.

A NUL character in an address or a search is refused as unknown. Postgres can't look for one, and 503 would make a sender try for days.

A practice store is opened only from our own page. A browser says where a request comes from (`Sec-Fetch-Site`), so another website can't use up a visitor's stores behind their back.

Keep only useful headers: content type, user agent, and the sender's own. Never cookies or authorization.

**Practice stores are for strangers, and run on free hosting, so each limit below exists to keep one visitor from spoiling it for the next.** An operator's workspace has none of them and is never deleted.

| Limit | Why this number |
|---|---|
| 5,000 events or 5 MB a store, then 429 with a plain reason | 100 sample events come to about 0.4 MB. One event of 4 MB still fits |
| 300 MB in all stores together, then 429 | Leaves room in a 500 MB database to finish what was accepted. Not the size of the database, which doesn't shrink when events are deleted |
| 1,500 tries caused by the buttons in a store, then those answer 429. Checked before each press, so the last press may go over | Every try is kept, and none of the limits above counts it. By pressing them all day one visitor could have filled the database, which real stores share. Our own retries of a single event don't count. The tries that check a held app do, because they look the same as "Try now" there. On an app that isn't on hold, "Try now" marks the tries it brings forward as made by hand, or it would be a way around this limit. The checks of a held app come to about 60 before a practice app works again after 45 minutes |
| 30 stores a visitor in 24 hours, and 50 MB in all of theirs together | A visitor is one connection, and an office shares one: ten were soon used up by a few people trying it. It is the 50 MB that keep one visitor from filling the 300 MB. With them it takes six |
| A store goes 7 days after the last visit, or 24 hours after it while all stores together hold over 240 MB | Checked once an hour. Without the second part, six visitors could keep everyone's samples out for a week. 24 hours, so a store opened in the evening is still there the next morning |
| 100 stores in 10 minutes, from everyone | A flood from many addresses can keep others out for 10 minutes after it stops, not an hour |
| 64 MB of events on their way at once, in the worker | Section 13 |

What counts is everything of the sender's that we store: body, headers, id, type and customer. A sender chooses all of them.

A visitor is the address in `x-forwarded-for`, which Vercel sets itself so that it can't be made up. Of an IPv6 address only the first half counts: a home or a server gets a whole /64, so one machine could otherwise be a new visitor with every request. An IPv4 address written as IPv6 is still that IPv4 address. We keep only a hash of it, keyed with `VISITOR_SALT`. Without the key an address could be found by trying all of them. If the salt isn't set, each copy of the site makes up its own, so the limit is looser but still holds no address. With no such header, as on your own computer, only the other limits apply. People behind one office connection share an address, and so share the 30.

| Sender | Header | Check |
|---|---|---|
| Stripe | `Stripe-Signature: t=...,v1=...` | HMAC-SHA256 hex of `<t>.<raw body>`; any one `v1` may match; `t` within 5 minutes |
| Shopify | `X-Shopify-Hmac-Sha256` | HMAC-SHA256 base64 of the raw body |
| GitHub | `X-Hub-Signature-256: sha256=...` | HMAC-SHA256 hex of the raw body |
| Custom | none | The unguessable address is the only protection, and "Connect" says so |

| Event | Name, email | Order |
|---|---|---|
| Stripe `payment_intent.succeeded` | `data.object.shipping.name`, `receipt_email` | `metadata.order_id` |
| Stripe `checkout.session.completed` | `data.object.customer_details` | `client_reference_id` |
| Shopify orders | `customer`, `email` | `name` (such as #1042) |
| GitHub, anything else | none | none |

Type is the body's `type` for Stripe, `X-Shopify-Topic`, `X-GitHub-Event`, and `type` or "custom" for Custom. Check the field names against the official docs when writing each one.

## 13. The worker

One process, one loop, once a second:

1. Update the heartbeat.
2. Ask in one query which apps have work: not held, with a due delivery (waiting and due, or sending with an expired lease); or held, with `next_probe_at` passed. Skip apps inside `resume_after`.
3. Start a turn for each, without waiting for the others. An app whose last turn is still running is skipped.
4. Open and close overdue and signature alerts. Send unsent messages, apart from the lanes and from each other. After a minute with nothing to deliver, only every 5 seconds.
5. Once an hour, delete practice workspaces not visited for 7 days. Loading Now sets `last_seen_at`.

**A quiet worker asks less.** Step 4 is ten of the twelve queries in a round. Asked every second, day and night, they made up most of the 3 GB a month that an idle worker takes out of the database, of the 5 GB that the free plan allows. Steps 1 and 2 stay at once a second, so a delivery is never later because of this. A message can be up to 5 seconds later, and only if nothing was delivered in the minute before.

If the database goes away, reconnect with growing waits up to 30 s and carry on. The process must not exit.

A database can also go silent: the connection stays open and no answer ever comes. The site and the worker therefore give up on any query after 15 s and throw its connection away without a word, because a dead connection can't carry a rollback either. For the worker that is a lost database like any other. For the receiving route it is a 503. Without the limit one silent connection stopped every delivery for good, even after the network came back.

The other end may not notice. A database that has heard nothing would keep the transaction open and the lane locked, for hours by default. So every transaction also tells the database to end it after 15 s without a next step.

A query we gave up on may still have been committed. Nothing is lost. A claim runs out with its lease, and the timeline then says we stopped before hearing back, though nothing was sent. A repeated finish only settles its own attempt. A sender that heard 503 sends the event again, and its id marks the repeat. A Custom sender that gives no `Idempotency-Key` gets two events that way.

**A turn** claims, sends, and claims again whenever a request finishes and at least once a second, until nothing is due and nothing is in flight. It starts at most 10 requests a second.

**Practice events share one limit in the worker, and nothing else does.** Lanes don't share limits, so that one app can't slow another. Practice stores are the exception, because strangers can open any number of them: 150 deliveries of 4 MB at once took 1.4 GB, and the worker's host allows 1 GB. So all practice events being sent at one time add up to at most 64 MB. Events over 100 KB may use only the first 48 MB, which keeps room for ordinary ones in other lanes. What doesn't fit stays `waiting` and is asked about again a second later, with no try used up. An operator's workspace isn't counted and never waits for this.

**Claim**, one transaction:

```sql
-- everything about a lane happens under this lock
select ... from apps where id = $app for no key update;

select id, next_kind from deliveries
where app_id = $app
  and ((state = 'waiting' and next_try_at <= now())
    or (state = 'sending' and lease_until < now()))
order by created_at, id
limit $slots;

update deliveries set state = 'sending', lease_token = $token,
       lease_until = now() + interval '30 seconds', last_tried_at = now(), next_kind = 'retry'
where id = any($ids);
```

**`for no key update`, not `for update`.** Saving a new event takes a light lock on each app's row because of the foreign key. A plain `for update` blocks that, so one stuck lane would stop us receiving events for everybody. Tested on Postgres 16.

If `resume_after` is in the future, claim nothing. It must be checked here, under the lock, or a running turn sends its whole queue to an app that asked us to wait.

`$slots` is 5 minus the rows now in `sending` with a live lease, so two workers during a deploy share one limit. The 10 a second is counted per worker and can double for those few seconds.

There is no `skip locked`: the lock on the app already makes two workers take turns, and one lock is easier to reason about than two.

If the app is held, claim one row only, and only if `next_probe_at` has passed and nothing else is in flight. Choose it from the same rows (`waiting`, or `sending` with an expired lease), but ignore `next_try_at` and order by `last_tried_at nulls first, created_at`. Set `next_probe_at` 30 s ahead, the length of the lease. **Never set it to null:** if the worker dies during a probe, a lane with no next probe is held for ever.

In the same transaction mark any unfinished attempt of a reclaimed row `unknown`, then insert the new attempt. Commit before sending.

**Finish**, one transaction, same lock first. It applies only if the delivery is still `sending` with our lease token.

Every result first compares with the app's `last_result` (two refusals in a row open the alert, only accepted or turned down closes it), then replaces it.

| Result | Delivery | Lane |
|---|---|---|
| Accepted | accepted; `accepted_at` set if empty | `failures_in_a_row` 0; `last_accepted_at` now; if held, end the hold |
| Turned down | needs you; `delayed` | `failures_in_a_row` 0; if held, end the hold; open a turned-down alert |
| Slow down | waiting, due at `resume_after` | set `resume_after`; if held, `next_probe_at` the same |
| 409 after no answer | waiting, due by 5.2; `tries` + 1; `delayed`; `last_failed_at` now | `failures_in_a_row` 0; if held, end the hold |
| Refusing, trouble | waiting, due by 5.2; `tries` + 1; `delayed`; `last_failed_at` now | `failures_in_a_row` + 1; if held and this was a probe, set the next by 5.3; if not held, start a hold when 5.3 says so |

- **Different events failing** means at least 2 deliveries for this app are waiting or sending with `last_failed_at` later than the app's `last_accepted_at`, or with any `last_failed_at` if the app has never accepted anything.
- **Start a hold**: `held_at` now, `next_probe_at` in 10 s, everything waiting or sending is `delayed`, open a `held` alert.
- **End a hold**: `held_at` null. Everything waiting is `delayed`, due now, with `tries` 0. Close the `held` alert.
- **Held with nothing waiting or sending**: end the hold.

If the lease has passed to someone else, an acceptance still marks the delivery accepted, because the app has it, and the newer request's result is then ignored. Any other late result only completes its own attempt row.

**If the worker dies mid-delivery**, the lease runs out within 30 s and the delivery is claimed again. The timeline says "We stopped before hearing back", and below it is the next try. The app may have acted on the first copy, so it can receive an event twice. On a normal shutdown the worker stops claiming and gives running requests 12 s: their own limit of 10, and time to write down the answer.

The 10 s limit is one abort signal covering DNS, connecting, headers and the first 2 KB of the body. The rest of the body is discarded.

## 14. What an app receives

The original body, byte for byte, with the original content type, signed by the [Standard Webhooks](https://www.standardwebhooks.com/) format, which has ready-made libraries:

| Header | Meaning |
|---|---|
| `webhook-id` | The event's id. The same on every try, for ever. **Ignore ids you have already processed** |
| `webhook-timestamp` | Seconds since 1970, fresh each try. The moment the try began, by the database's clock: an app refuses a signature that is 5 minutes off, and the worker's own clock may be |
| `webhook-signature` | `v1,` and the base64 HMAC-SHA256 of `<id>.<timestamp>.<body>`. The key is the base64 part of the app's `whsec_` secret |
| `backstop-source`, `backstop-type`, `backstop-attempt` | For example `stripe`, `payment_intent.succeeded`, `3`. **Not covered by the signature** |

The Standard Webhooks signature covers the id, the time and the body, and nothing else. So where the body says what happened, as Stripe's does, an app should read it there. Shopify and GitHub say it only in a header, so for those `backstop-type` is all there is. Someone who changes it needs a genuine request less than 5 minutes old whose id the app hasn't seen, and that is what checking the time and the id is for.

We sign afresh because Stripe's library rejects signatures over 5 minutes old, so passing on the original would make every late delivery fail.

The practice app checks signatures the way a real one should, because people will copy it: a constant-time comparison of equal lengths, over the raw bytes, nothing older or newer than 5 minutes, and nothing at all while its secret is missing or too short.

Delivery is at least once and unordered. An app should record `webhook-id` in a unique column in the same transaction as its own work.

**A Custom event can say anything.** Its address needs no signature, so whoever has it can send a body that looks like a Stripe payment, and the app gets it under our signature, which only proves that it came through Backstop. So an app must decide by `backstop-source` who an event is from, before it reads the type in the body. We set that header ourselves, from the address the event came to, and no sender can choose it. The Connect panel says so. The signature covers neither that header, so it is only worth as much as the signature check before it, and https between us and the app, which `app` insists on.

**Four of the sender's event headers are passed on**, so that a handler written for the sender still finds them: `X-Shopify-Topic`, `X-Shopify-Shop-Domain` and `X-Shopify-API-Version` from a Shopify source, `X-GitHub-Event` from a GitHub source. Nothing else is, and never a signature, a cookie or anything about who is asking. A Custom source passes on none: anyone who has its address could otherwise send an app something that looks like Shopify's, under our signature. They are **not covered by the signature** either, ours or the sender's, so what is said above about `backstop-type` holds for them too. A handler written for the sender then needs one change: check our signature instead of the sender's. The Connect panel lists every header we send, and a test keeps that list complete.

App and message addresses are set only by the operator and must be `https`. Practice apps are recognised by `practice_mode` and their address is built from `PUBLIC_URL`.

### What browsers are told

The workspace link is the only key, so it must not leak, and content from senders must never run.

| Header | Where | Why |
|---|---|---|
| `Content-Security-Policy` with a nonce made for each request | Pages | Only our own scripts and styles run. No page can frame ours |
| `Referrer-Policy: no-referrer` | Everything | A link out of a workspace would otherwise carry its address |
| `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` | Everything | A payload is never taken for a web page. Older browsers don't frame us either |
| `Cache-Control: no-store` | Every answer under `/api/w/` and a new store's link | They hold secrets and customers. No copy stays behind on a shared computer, or after the link was replaced |

The policy is made in `proxy.ts`, because a nonce has to differ for each request. So every page has to be made on request too, including the one for an address that leads nowhere. On a developer's own computer it also allows eval and inline styles, because the Next.js tools need them. The rest is in `next.config.ts`.

Whoever has the workspace link can open Connect. So in a real workspace it never sends out a sender's signing secret: Riya has it from Stripe, and it would let a stranger forge payments. A practice store shows them, because visitors sign their own test events with them.

An app's own secret is shown once, by the operator command that adds the app. Connect shows it only in a practice store, and hides it until asked. In a real workspace whoever has the link could otherwise sign requests to her apps. No command shows it again. If it is lost, remove the app and add it anew.

**An event page says that a request was signed, never the signature.** Shopify and GitHub sign only the body, so body and signature together are enough to post the event again as a new one.

**A link that got out can be replaced.** `new-link` swaps it in one step: from that moment the API answers 404 to the old one, and an open page says within seconds that the workspace is gone. Senders and apps notice nothing. It can't take back what was read before: events, and the Custom address, which needs no signature. Until 26 December 2026 the page also showed the apps' secrets. The command says so. Alerts don't carry the link.

### The way back

The link is the only key, and it isn't in the alerts. So there are three ways back to a workspace, and none of them is a second key.

**A device remembers what it has opened.** Once a workspace's page has loaded, it asks `POST /api/w/:ws/remember`, once for each time the page is opened. The answer sets the cookie `backstop_opened`: the links of the workspaces opened on this device, the latest first. It is `HttpOnly`, `SameSite=Lax`, for the whole site, and `Secure` when the site's address is https. It lasts 180 days from the last time any workspace was opened here: outages are rare, and a memory of a month would be gone by the next one.

- It has room for 8. The one just opened always gets in. For room, the practice store opened longest ago goes first. A real workspace goes only when all the others are real too.
- Anything in it that isn't 40 characters from 0 to 9 and a to f, or no longer opens anything, is dropped when it is written.
- Two pages opened in the same second may overwrite each other, and the later one wins. The other is remembered the next time it is opened.

**The cookie opens nothing by itself.** The API never reads it, except to write it anew: whoever wants data still needs the link in the address. So another site can't use it to press a button here. When `new-link` replaces a link, every device that remembers the old one is shut out with it.

**What it costs:** whoever uses the same browser finds the workspace on the front page. The browser's history already gives them the link, but this is easier to find. So the front page says how to forget it.

**An alert ends with `<site>/open/<workspace id>`**, and so do the all-clear and the message after a hold. The id is not a secret and isn't accepted anywhere else, except in `remember`, to compare. The site has to be rolled out before the worker, or the first links lead nowhere for some minutes.

| Who opens it | What happens |
|---|---|
| A device that remembers this workspace, and the link still works | It goes straight to the workspace, never cached. Only when the browser opens a page (`Sec-Fetch-Dest: document`, or none): a script that fetches the address gets the page below, and never reads the link |
| Everybody else, also for an id that doesn't exist or isn't one | "Use your Backstop link once on this device. After that, alerts open your workspace straight away here. Never had a link? Ask a teammate who uses Backstop, or whoever runs it." One field for the link, and the button "Open". It names no workspace, and it is the same page for every id: whoever reads the channel learns nothing |
| A device that remembers something, while the database can't be reached | "Backstop can't look this up right now. Try again in a moment." and the same field. Never that the link is wrong |

She pastes the whole link, or only its last part. The page takes the 40 characters after `/w/`, or all of it if it is nothing but those 40, in capitals too. It asks `remember` with them and with the id from the address, and only a match is remembered. The field has no name, so that a form sent before the page's script runs carries nothing into an address.

| Answer | What shows |
|---|---|
| It is that workspace | The workspace opens. From then on this device goes straight there |
| It is another workspace (409) | "That link opens another workspace, not the one this alert is about." Nothing is opened or remembered: she would see "All quiet" on the wrong page |
| 404 | "That link doesn't open anything. It may have been replaced, or part of it is missing. Ask whoever runs this Backstop for the current one." |
| The field is empty | "Paste your Backstop link first." |
| It is the link from an alert | "That is the link from an alert, which holds no key. Yours has /w/ in it. It was given to you when Backstop was set up." |
| No such 40 characters | "That isn't a whole Backstop link. It ends in /w/ and 40 letters and digits." |
| Anything else | What went wrong, as everywhere. What she pasted stays |

An app such as Slack may open links in a browser of its own, which remembers for itself. There she does this once too. Under the field: "Lost it? Whoever runs this Backstop can look it up. Asked again on the same phone? Slack and other apps may open links in a browser of their own, which asks once too."

**The front page offers what this device remembers.** Up to 3 that still exist, real workspaces before practice stores and then the latest first: "Go back to Riya's store", or "Go back to your practice store", with how many events are in it and when it was opened first, because every practice store has the same name. With several, the first is "your latest practice store" and the others are "an earlier practice store". The first is the filled button, and "Open a new practice store" becomes an outline. They lead to `/open/<id>`, so the page itself holds no key. Below: "Not your computer? Forget what was opened here". It asks first, since it takes away the way back: "Nothing is deleted, but the links are then the only way back in." Afterwards it says "Forgotten.", and the focus goes there. `POST /api/forget` removes the cookie, and like every button only from our own pages. If the database can't be reached, the list is left out and "Forget" stays.

**Whoever runs Backstop can look a link up.** `list` with nothing after it lists the real ones: name, id, when it was made and when it was last open. Never a link. It isn't called `workspaces`, because `workspace` makes a new one. `link <workspace>` shows the current link of one, and changes nothing: a lost link is no reason to shut out the others who use it. `new-link` stays for one that got out. Every command takes a workspace's id where it takes the last part of its link, because otherwise whoever lost the link couldn't name the workspace. This opens nothing new: these commands run with the database's own password.

## 15. API and commands

`:ws` is the workspace token. Every query filters by that workspace, whatever id is asked for.

| Route | Purpose |
|---|---|
| `POST /in/:token` | Receive |
| `POST /api/workspaces` | Create a practice store |
| `GET /api/w/:ws/now` | Everything on Now |
| `GET /api/w/:ws/events?app&state&q&from&to&before`, `GET .../events/:id` | List and event page. With one app and `needs_you`, also how many there are on all pages, and `asOf`, when the newest was turned down |
| `POST /api/w/:ws/deliveries/:id/send-again` | Body `{ lastTriedAt }`. Does nothing if that has moved on, or while sending |
| `POST /api/w/:ws/apps/:id/send-all-again` | Every delivery that needs her. Takes the version of the list she saw. Returns the number |
| `POST /api/w/:ws/apps/:id/send-these-again` | Body `{ asOf, q, from, to }`, `asOf` as the list gave it. Those that match and were turned down no later than `asOf`, the oldest 1,000. Returns the number |
| `POST /api/w/:ws/deliveries/:id/dismiss`, `POST /api/w/:ws/apps/:id/dismiss-all` | "I've handled this", and the same for everything the app turned down. The second takes `{ asOf }`, when the newest one she saw was turned down. Both return the number |
| `POST /api/w/:ws/apps/:id/try-now` | Probe or due now. Does nothing before `resume_after`: the app asked us to wait (5.5) |
| `POST /api/w/:ws/practice/send`, `/burst`, `/outage`, `/reset`; `PATCH .../practice/apps/:id` | Practice panel, practice workspaces only |
| `POST /practice/app/:id`, `POST /practice/inbox/:ws` | The practice apps and inbox |
| `POST /api/w/:ws/remember` | Remembers the workspace on this device (section 14). Body `{ id }` if it has to be that one, otherwise 409 |
| `POST /api/forget` | Forgets all of them on this device |
| `GET /open/:id` | Where alerts lead. Opens the workspace on a device that remembers it, and asks for the link on any other |
| `GET /api/health` | For a monitor outside. 200 if the worker was heard from in the last 60 s, otherwise 503, also when the database can't be reached. Says nothing else: anyone can ask |

The worker sends the alerts, so it can't report its own death. That is what `/api/health` is for. 60 s and not 20 as on the page, because a deploy may take that long and shouldn't wake anyone.

```
npm run operator -- workspace "Riya's store"
npm run operator -- source <workspace> shopify "Shop" --secret ...
npm run operator -- app <workspace> "Orders" https://... --customers-notice
npm run operator -- alerts <workspace> https://hooks.slack.com/...
npm run operator -- list                                    # the workspaces: names and ids, never links
npm run operator -- list <workspace>                        # its apps and senders
npm run operator -- link <workspace>                        # the current link, for somebody who lost it
npm run operator -- new-link <workspace>
npm run operator -- backfill <workspace> <app>
npm run operator -- remove-app <workspace> <app>            # says what would happen
npm run operator -- remove-app <workspace> <app> --yes
```

`<workspace>` is its id, or the last part of its link. Each prints the address or secret it made. A new app gets events from then on, not old ones. Burst and outage run inside one Vercel function lasting up to 25 s.

## 16. Tests

Vitest against a real Postgres in `TEST_DATABASE_URL`. Time and the app's answers are passed in, so waits are tested without waiting. Written before the code they cover, most important first:

1. A database failure while receiving gives 503 and leaves nothing behind.
2. The same Stripe id twice, at the same moment, gives one event. Two Custom events with identical bodies and no id give two. A NUL in a customer's name is saved.
3. A bad signature, then a good request with the same id: the good one is saved.
4. Two workers claiming 50 deliveries never take the same one.
5. A delivery never finished is claimed again after its lease. A late acceptance counts, a late failure doesn't. **A worker that dies during a probe doesn't leave the lane held for ever.**
6. The policy table: every status, every wait.
7. The lane: holds only with 2 different events, including for an app that has never accepted one; probes rotate; accepted or turned down ends it; a 429 stops the queue at the 5 already sent.
8. **An outage of any length, answering 503 or 404, leaves nothing in "needs you".**
9. One event that always fails doesn't delay the others. A slow app doesn't delay another app.
10. 100 turned down, then "send all again" twice: each sent once more, and the other app gets nothing.
11. Follow-up: one person across two senders counts once; an isolated failure is still listed the next morning; an app customers don't notice lists nobody.
12. Another workspace's token can't read or change anything, tried on every route there is: a new route fails the tests until it is on the list. What a sender wrote never comes back as a web page.
13. An event is saved while another transaction holds the lane's lock.
14. The real worker against real local servers. A hung app doesn't delay a healthy one. Every answer is recorded. A hung app is cut off at 10 s, before its lease runs out. `Retry-After` is obeyed. At most 10 requests start in a second. An answer that couldn't be saved is saved on the next try. The heartbeat moves. Stopping waits for requests already sent and starts no more. A silent database connection doesn't stop it.
15. Hourly cleanup deletes practice stores not visited for 7 days, and never an operator's workspace, however old. "Start over" refuses an operator's workspace and leaves its rows alone.
16. The receiving route itself answers 200, 401, 404, 413 and 503, and its 200 comes only after the commit.
17. Messages about an operator's workspace go to its own address, never to the practice inbox. With no address set, nothing is sent.
18. Event types named like built-in properties, and JSON nested 20,000 deep, show like any other. A page that throws shows a way back.
19. A visitor's 31st store in a day is refused, however fast they press, and another visitor's first isn't. Headers count towards a store's limit. One visitor filling every store they can open, for a week, leaves room for a stranger's.
20. The worker never holds more than 64 MB of practice events. Large ones waiting for room don't hold up small ones in other lanes or an operator's workspace, and a held app isn't released because there was no room to probe it.
21. An open alert sends again when its count has doubled and an hour has passed, not sooner, and not for ordinary traffic. 401, 401, 503 keeps the alert open and says what the app answers now.
22. A message first tried an hour after its alert opened still gets its hour of tries. The end of "overdue" mentions what was turned down.
23. A 409 after a timeout is tried again, at most 3 times, without holding the lane. Any other 409 needs her at once.
24. Dismissing works on what needs her or waits, never on what is being sent, also when a worker claims it at the same moment. It clears the headline, counts, alerts and follow-up line, keeps every try, and "Send again" undoes it.
25. A healed outage and its late customers are there after 6 days and gone after 7, or when the store is emptied. One late event is never "All quiet". The copied list has late customers with the time their event was accepted. A customer without an email is listed by name and order.
26. The practice app refuses a wrong, short, missing, stale, future or malformed signature, and everything while its secret is empty. It accepts one good signature of several.
27. Every page carries the policy with a new nonce each time, and Next.js is told it. Events, the API and the practice apps don't wait for it. Every header we send to an app is in Connect.
28. Times are picked in the visitor's zone, in winter and summer, and a time without a zone is refused. The last microsecond of the last minute is in. "Send these again" sends what the filter matched when she read it, on all pages, each once, to one app, the oldest 1,000 per press. New failures neither join nor block it. It never touches what was accepted, handled, waiting or being sent.
29. An app on hold behind 503 that then answers 402 keeps every event, and takes them all once it is back. 421, 423 and 499 give up on nothing either.
30. A relapse within the hour is told. An app that goes back and forth sends at most two openings and one all-clear in its first hour, and never an all-clear while it is refusing. Bad signatures followed by 24 quiet hours are never called fixed.
31. A browser that is offline says so, and `/` typed in a field stays in it.
32. A /64 is one visitor, two IPv4 addresses are two, however they are written. `Retry-After` of `1.5`, `-5` or nonsense, and a worker whose clock is an hour fast, wait the right time. Nothing under `/api/w/` may be cached. A NUL is never a 500 or a 503.
33. A hold of 5 minutes or more is told once, after the events that waited are settled, with the right number of events and customers. Never while the app is on hold again, at most once an hour, and not for what she handled or what was turned down before it. A shorter one is never told.
34. `/api/health` answers 200 only while the worker is heard from, and 503 without a word about why when it isn't or the database is gone.
35. A message address that hangs delays no other message, not by a second.
36. "Accepted late" lists exactly the events the number beside the app counts.
37. "I've handled these" takes what she saw and leaves what was turned down after that.
38. A second burst within 30 seconds is refused, also when both are pressed at once. A body over 4 MB is refused by its `Content-Length` before it is read, and at 4 MB if that header is missing or lies.
39. A name written from right to left can't move the order number. The first customer in a practice store is Kavya Shah.
40. After the database was out of reach for over a minute, Now says from when to when, for 3 days. Not for a shorter time, an ordinary error in one query, a time when the worker was off, or a store opened later.
41. An app gets the sender's event headers only from a source of that sender, and never a signature.
42. A removed app gets nothing more and is in no list of apps, nothing it never took is called arrived or accepted, also when an event arrives at the same moment. What waited is handled, its alerts end without a message, other apps notice nothing, and its history stays. Nothing happens without `--yes`, or while something is being sent to it.
43. `backfill` sends the oldest event first.
44. Now never says "All quiet" within an hour of turning an event away for lack of room, and says which limit it was. "Start over" clears it.
45. After 1,500 tries that the buttons caused, a practice store refuses more, whichever button asks, also when it was "Try now" on an app that isn't on hold. Our own retries of a single event don't count.
46. The message about an ended hold doesn't say "is back" while the app gives newer events no answer, and counts what she sent again meanwhile.
47. The Events page asks again every 2 seconds, also while the clock beside it redraws the page. Checked in a browser, not in the tests: section 16 has none that open one.
48. An event turned down after she dealt with the earlier ones is told after the same 15 seconds as any other, also when she handled them and their all-clear is still waiting its hour. One turned down while the earlier alert is open is not.
49. After an outage and then 100 events turned down and sent again, the sentence is about the 100, then the outage, and counts the two apart. A single retry after an outage doesn't push the outage aside. The message says 100, also when they came one after another for 10 seconds.
50. With under 240 MB in all practice stores one unseen for 6 days stays. With more, one unseen for 25 hours goes and one seen today stays. An operator's workspace always stays.
51. `webhook-timestamp` is right when the worker's clock isn't.
52. An alert's link goes straight to its workspace on a device that opened it before, and only there. It holds no key, and shows the same page for a workspace that exists and one that doesn't. After `new-link` a device that remembers is shut out. A remembered link never lets the API answer. Eight practice stores don't push out a real workspace.
53. The front page offers what the device remembers and holds no key itself. Whoever runs Backstop can find a workspace whose link is lost, and show the link without breaking it.

Tests empty their database, so they first check that it isn't the live one. On Supabase one database has a direct host and pooler hosts, with the project named in the host or in the user, so the project is compared and not the text of the address. Elsewhere the host and database name are compared and the port is ignored, because a pooler often has its own. An address that can't be read, a pooler address that names no project, one whose options overrule its host, or a remote one with no live address to compare it with, is refused too.

## 17. At 100 times the traffic

About 1,000 events a second at peak, against the 10 a second of T1. The database breaks first: one small shared machine taking a write per request, with bodies in the same tables. In order: a bigger database and batched inserts; bodies moved to object storage; `attempts` partitioned by day; more workers, which claiming already allows; a queue in front of the database only if writes are still the limit. The pace of 10 a second per app would also have to rise, or a busy app falls behind for good, and the lock on each app row then becomes the next limit.
