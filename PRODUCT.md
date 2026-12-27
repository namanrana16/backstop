# Backstop

A customer writes, “I paid last night. Where’s my order?” Riya knows her server was down for twenty minutes. It’s running now. What she still needs to know is whether **this payment reached Orders, who else might be waiting, and which deliveries need her help**.

## The first decision

Find the payment by email or order number and look at the two copies. If Analytics accepted its copy and Orders is returning 503, Backstop keeps trying Orders. If Orders read the payment and rejected it with 422, Riya can inspect the response, fix the handler and send just that copy again. If hundreds were affected, she can filter by app and time and send them together.

What if Orders answered 200 but the order is missing? Backstop says **Accepted**. Riya still needs to check the order system before risking a duplicate.

## Why another webhook tool?

The recovery path depends on the sender. [Stripe](https://docs.stripe.com/webhooks#automatic-retries) retries live deliveries for up to three days. [Shopify](https://shopify.dev/docs/apps/build/webhooks/troubleshoot) has a limited retry window. [GitHub](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries) leaves redelivery to you. A team can build a queue, or use a service like [Hookdeck](https://hookdeck.com/docs/events) to inspect attempts and retry failures in bulk.

My question was what happens after that. If one purchase produced a Stripe payment and a Shopify order, should Riya write two emails? I based this on [documentation research](docs/research/findings.md). I’d test the customer view with a store team.

## The extra feature

The **follow-up list** groups delayed events for customer-facing apps by email and shows the affected orders. People still waiting appear first. Without an email, Backstop falls back to the sender and order number, or lists an event separately. A shared email can group two people, so the list is for review before contacting anyone.

I left out a revenue-loss total because two senders can describe the same purchase. I also left out alerts for a quiet sender. A quiet Tuesday is hard to distinguish from a broken integration without a history of normal traffic.

## What changed on screen

The visual idea came from a carbon-copy receipt. Each app gets a copy and stamps it when it accepts the event. In the [first version](docs/screens/first-version-held.png), a solid pink row made the healthy app look like the problem. In the [revised version](docs/screens/held.png), colour sits on the edge and the headline says what needs attention. “Still waiting” also replaced “need help” during automatic retries. The old wording contradicted the advice to do nothing.

## What I’d build next

I’d compare Stripe’s event IDs with the IDs Backstop saved during a suspected gap. I’d test it with deliberately omitted payments and count how many it finds, how many it flags incorrectly and how often recovery creates a second order.
