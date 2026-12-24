import { createHmac, timingSafeEqual } from 'node:crypto';

// How an app should check that a request really comes from Backstop. Written to be copied: it uses only
// Node, and nothing from the rest of this project. The format is https://www.standardwebhooks.com/.

const TOLERANCE_SECONDS = 5 * 60;
const SHORTEST_KEY = 24; // bytes, from the same standard

/** Returns why the request must be refused, or null if it is good. `body` is the raw bytes, before any JSON parsing. */
export function checkSignature(secret: string, headers: Headers, body: Buffer, now = new Date()): string | null {
  // A setting that is missing or misspelled can become an empty key, and anyone can sign with an empty key.
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  if (key.length < SHORTEST_KEY) return 'The signing secret is missing or too short.';

  const id = headers.get('webhook-id') ?? '';
  const timestamp = headers.get('webhook-timestamp') ?? '';

  // Someone who captured a good request could send it again for ever. After 5 minutes it stops working.
  // Within them, remember the ids you have handled: we send an event again too, with the same webhook-id.
  const age = now.getTime() / 1000 - Number(timestamp);
  if (!/^\d+$/.test(timestamp) || Math.abs(age) > TOLERANCE_SECONDS) {
    return "The webhook-timestamp isn't within 5 minutes of now.";
  }

  // The id and the time are signed together with the body, so none of them can be changed.
  const expected = Buffer.from(createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest('base64'));

  // Backstop sends one. The standard allows several, separated by spaces, for while a secret is being replaced.
  const given = (headers.get('webhook-signature') ?? '').split(' ').filter((one) => one.startsWith('v1,')).map((one) => Buffer.from(one.slice(3)));
  // Not ===, which stops at the first wrong character: how long it takes would tell an attacker how much
  // of a guess is right. timingSafeEqual always reads everything, but throws unless the lengths are equal.
  const good = given.some((one) => one.length === expected.length && timingSafeEqual(one, expected));
  return id && good ? null : 'Bad signature.';
}
