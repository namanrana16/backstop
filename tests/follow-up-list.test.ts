import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { FollowUpList } from '@/components/FollowUpList';
import type { AppView, FollowUp, Person } from '@/lib/view';

vi.mock('@/components/Shell', () => ({ useStore: () => ({ token: 'store', api: '/api/w/store' }) }));

const apps = [{ id: 'orders', name: 'Orders app', customersNotice: true }] as AppView[];
const person = (changes: Partial<Person>): Person => ({
  key: 'k', email: 'kavya.shah@example.com', name: 'Kavya Shah', orders: ['#1042'], state: 'needs_you', status: 422, acceptedAt: null, app: 'Orders app', events: 1, ...changes,
});
const render = (followUp: Partial<FollowUp>) =>
  renderToStaticMarkup(createElement(FollowUpList, { apps, followUp: { people: [], outstanding: 0, late: 0, unnamed: 0, ...followUp } }));

test('with nobody on it there is no table and nothing to copy, but it says what it covers', () => {
  const html = render({});
  expect(html).toContain('No customer to follow up');
  expect(html).not.toMatch(/<table|<button/);
  expect(html).toContain('Stripe payments and checkouts, and Shopify orders');
});

test('late customers can be copied when nobody is outstanding', () => {
  const html = render({ people: [person({ state: 'accepted', acceptedAt: '2026-12-24T03:00:00Z' })], late: 1 });
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Copy 1 customer</);
});

test('someone without an email is shown by name or order, and searched for by the same', () => {
  const html = render({ people: [person({ key: 'a', email: null }), person({ key: 'b', email: null, name: null })], outstanding: 2 });
  expect(html).toContain('No email in the event');
  expect(html).toContain('href="/w/store/events?q=Kavya%20Shah"');
  expect(html).toContain('href="/w/store/events?q=%231042"');
  expect(html).toContain('Order #1042');
});

test('a long list says how many it shows, and that the copy has everyone', () => {
  const people = Array.from({ length: 100 }, (_, n) => person({ key: String(n) }));
  expect(render({ people, outstanding: 230, late: 20 })).toContain('Showing 100 of 250. The copied list has everyone.');
});
