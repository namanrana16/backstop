import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { Secret, SentHeaders } from '@/components/Panel';
import { requestHeaders } from '@/lib/engine/send';
import type { SourceKind } from '@/lib/types';

/** Everything we keep of what a sender sends, and some that nobody should pass on. */
const EVERY_HEADER = {
  'content-type': 'application/json', 'stripe-signature': 't=1,v1=a', 'x-shopify-topic': 'orders/create', 'x-shopify-shop-domain': 'riya.example.com',
  'x-shopify-api-version': '2026-10', 'x-shopify-hmac-sha256': 'a', 'x-shopify-webhook-id': '1', 'x-github-event': 'push', 'x-github-delivery': '1',
  'x-hub-signature-256': 'sha256=a', 'x-hub-signature': 'sha1=a', 'user-agent': 'GitHub-Hookshot', cookie: 'a=b', authorization: 'Bearer a',
};

vi.mock('@/components/Shell', () => ({ useStore: () => ({ token: 'store', api: '/api/w/store' }) }));

test('Connect names every header we send, so nobody has to read our code', () => {
  const html = renderToStaticMarkup(createElement(SentHeaders));
  const from = (sourceKind: SourceKind) => requestHeaders({
    deliveryId: 'd', eventId: 'e', attemptId: 'a', leaseToken: 'l', generation: 0, appId: 'p', number: 1, kind: 'first', startedAt: new Date(), url: null,
    signingSecret: 'whsec_AAAA', sourceKind, type: 't', headers: EVERY_HEADER, body: Buffer.from(''),
  });
  const sent = { ...from('stripe'), ...from('shopify'), ...from('github'), ...from('custom') };
  for (const name of Object.keys(sent)) expect(html.toLowerCase()).toContain(`>${name}<`);
  expect(html).toContain('Stripe-Signature');
  // Anyone with the Custom address can send a body that looks like a payment, and we sign it.
  expect(html).toMatch(/check our signature, then <code>backstop-source<\/code>, and only then\s+the type in the body.*takes anything/s);
  // The signature is on three things. Saying so for each of the others keeps anyone from trusting them.
  const covered = ['webhook-id', 'webhook-timestamp', 'webhook-signature'];
  const unsigned = Object.keys(sent).filter((name) => !covered.includes(name));
  const [, list] = html.split('the signature doesn&#x27;t cover');
  for (const name of unsigned.filter((name) => name.startsWith('backstop-'))) expect(list).toContain(name);
  expect(list).toContain('sender’s own'.replace('’', '&#x27;'));
});

test('of the sender\'s own headers an app gets four that say what happened, each only from the sender it belongs to', () => {
  const passedOn = (sourceKind: SourceKind) => {
    const sent = requestHeaders({
      deliveryId: 'd', eventId: 'e', attemptId: 'a', leaseToken: 'l', generation: 0, appId: 'p', number: 1, kind: 'first', startedAt: new Date(), url: null,
      signingSecret: 'whsec_AAAA', sourceKind, type: 't', headers: { ...EVERY_HEADER, 'x-github-event': 'push\u2028é' }, body: Buffer.from(''),
    });
    return Object.fromEntries(Object.entries(sent).filter(([name]) => !/^(content-type|user-agent|webhook-|backstop-)/.test(name)));
  };
  expect(passedOn('shopify')).toEqual({ 'x-shopify-topic': 'orders/create', 'x-shopify-shop-domain': 'riya.example.com', 'x-shopify-api-version': '2026-10' });
  // A character that isn't allowed in a header would make every try fail.
  expect(passedOn('github')).toEqual({ 'x-github-event': 'push??' });
  expect(passedOn('stripe')).toEqual({});
  // Its address needs no signature, so it could otherwise pose as another sender under our signature.
  expect(passedOn('custom')).toEqual({});
});

test('a secret is not on the page until asked for', () => {
  const html = renderToStaticMarkup(createElement(Secret, { label: 'Stripe signing secret', text: 'whsec_made-up' }));
  expect(html).not.toContain('made-up');
  expect(html).toMatch(/<button[^>]*aria-label="Show Stripe signing secret"/);
  expect(html).toMatch(/<button[^>]*aria-label="Copy Stripe signing secret"/);
});
