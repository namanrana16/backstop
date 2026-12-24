import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { Secret, SentHeaders } from '@/components/Panel';
import { requestHeaders } from '@/lib/engine/send';

vi.mock('@/components/Shell', () => ({ useStore: () => ({ token: 'store', api: '/api/w/store' }) }));

test('Connect names every header we send, so nobody has to read our code', () => {
  const html = renderToStaticMarkup(createElement(SentHeaders));
  const sent = requestHeaders({
    deliveryId: 'd', eventId: 'e', attemptId: 'a', leaseToken: 'l', generation: 0, appId: 'p', number: 1, kind: 'first', url: null,
    signingSecret: 'whsec_AAAA', sourceKind: 'stripe', type: 't', contentType: 'application/json', body: Buffer.from(''),
  }, new Date());
  for (const name of Object.keys(sent)) expect(html.toLowerCase()).toContain(`>${name}<`);
  expect(html).toContain('Stripe-Signature');
  // The signature is on three things. Saying so for each of the others keeps anyone from trusting them.
  const covered = ['webhook-id', 'webhook-timestamp', 'webhook-signature'];
  const unsigned = Object.keys(sent).filter((name) => !covered.includes(name));
  const [, list] = html.split('The signature doesn&#x27;t cover');
  for (const name of unsigned.filter((name) => name.startsWith('backstop-'))) expect(list).toContain(name);
});

test('a secret is not on the page until asked for', () => {
  const html = renderToStaticMarkup(createElement(Secret, { label: 'Stripe signing secret', text: 'whsec_made-up' }));
  expect(html).not.toContain('made-up');
  expect(html).toMatch(/<button[^>]*aria-label="Show Stripe signing secret"/);
  expect(html).toMatch(/<button[^>]*aria-label="Copy Stripe signing secret"/);
});
