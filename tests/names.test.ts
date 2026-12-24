import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { FollowUpList } from '@/components/FollowUpList';
import { Name } from '@/components/Name';
import type { AppView, Person } from '@/lib/view';

vi.mock('@/components/Shell', () => ({ useStore: () => ({ token: 'store', api: '/api/w/store' }) }));

test('a name keeps its own direction, inside something that limits its height', () => {
  expect(renderToStaticMarkup(createElement(Name, null, 'نور حداد'))).toMatch(/^<span class="[^"]+"><bdi>نور حداد<\/bdi><\/span>$/);
});

test('the follow-up list writes every name and order like that', () => {
  const person: Person = {
    key: 'k', email: 'noor@example.com', name: 'نور حداد', orders: ['#1042'], others: [], state: 'needs_you', status: 422, tried: true, acceptedAt: null, app: 'Orders app', events: 1,
  };
  const html = renderToStaticMarkup(createElement(FollowUpList, {
    apps: [{ id: 'orders', name: 'Orders app', customersNotice: true }] as AppView[], followUp: { people: [person], outstanding: 1, late: 0, unnamed: 0 },
  }));
  expect(html).toContain('<bdi>نور حداد</bdi>');
  expect(html).toContain('<bdi>#1042</bdi>');
});
