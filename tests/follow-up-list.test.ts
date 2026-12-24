import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { FollowUpList } from '@/components/FollowUpList';
import type { AppView, FollowUp, Person } from '@/lib/view';

vi.mock('@/components/Shell', () => ({ useStore: () => ({ token: 'store', api: '/api/w/store' }) }));

const apps = [{ id: 'orders', name: 'Orders app', customersNotice: true }] as AppView[];
const person = (changes: Partial<Person>): Person => ({
  key: 'k', email: 'kavya.shah@example.com', name: 'Kavya Shah', orders: ['#1042'], others: [], state: 'needs_you', status: 422, tried: true, acceptedAt: null, app: 'Orders app', events: 1, ...changes,
});
const render = (followUp: Partial<FollowUp>) =>
  renderToStaticMarkup(createElement(FollowUpList, { apps, followUp: { people: [], outstanding: 0, late: 0, unnamed: 0, ...followUp } }));

test('with nobody on it there is no table and nothing to copy, but it says what it covers', () => {
  const html = render({});
  expect(html).toContain('No customer to follow up');
  expect(html).not.toMatch(/<table|<button/);
  expect(html).toContain('Stripe payments and checkouts, and Shopify orders');
});

test('"Trying again" only once something was tried', () => {
  expect(render({ people: [person({ state: 'trying', tried: true })], outstanding: 1 })).toContain('Trying again');
  const html = render({ people: [person({ state: 'trying', tried: false })], outstanding: 1 });
  expect(html).toContain('<span>Waiting</span>');
  expect(html).not.toContain('Trying again');
});

test('late customers can be copied when nobody is outstanding', () => {
  const html = render({ people: [person({ state: 'accepted', acceptedAt: '2026-12-24T03:00:00Z' })], late: 1 });
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Copy 1 customer</);
});

test('another order of the same customer has its own state beside it', () => {
  expect(render({ people: [person({ others: [{ order: '#1001', state: 'accepted' }] })], outstanding: 1 })).toContain('<bdi>#1001</bdi> accepted late');
});

test('an event without an order number is not mixed up with an order that is fine', () => {
  const html = render({ people: [person({ orders: [], others: [{ order: '#1001', state: 'accepted' }] })], outstanding: 1 });
  expect(html).toContain('An event with no order number');
  expect(html).toContain('<bdi>#1001</bdi> accepted late');
});

test('the button that copies says when some in the list are fine by now', () => {
  expect(render({ people: [person({})], outstanding: 2, late: 22 })).toContain('>Copy all 24, each with its state<');
  expect(render({ people: [person({ state: 'accepted', acceptedAt: '2026-12-24T03:00:00Z' })], late: 22 })).toContain('>Copy 22 customers<');
});

test('an order behind a hold is waiting, not on its way', () => {
  expect(render({ people: [person({ others: [{ order: '#1001', state: 'trying' }] })], outstanding: 1 })).toMatch(/<bdi>#1001<\/bdi> still waiting/);
});

test('says what happened to late events, not that nobody waits: a new one may be on its way', () => {
  const html = render({ people: [person({ state: 'accepted', acceptedAt: '2026-12-24T03:00:00Z' })], late: 5 });
  expect(html).toContain('5 customers&#x27; events were accepted late');
  expect(html).not.toContain('Nobody');
});

test('someone without an email is shown by name or order, and searched for by the same', () => {
  const html = render({ people: [person({ key: 'a', email: null }), person({ key: 'b', email: null, name: null })], outstanding: 2 });
  expect(html).toContain('No email in the event');
  expect(html).toContain('href="/w/store/events?q=Kavya%20Shah"');
  expect(html).toContain('href="/w/store/events?q=%231042"');
  expect(html).toContain('Order <bdi>#1042</bdi>');
});

test('a long list says how many it shows, and that the copy has everyone', () => {
  const people = Array.from({ length: 100 }, (_, n) => person({ key: String(n) }));
  expect(render({ people, outstanding: 230, late: 20 })).toContain('Showing 100 of 250. The copied list has everyone.');
});
