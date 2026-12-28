import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { AppCopies } from '@/components/AppCopies';
import type { AlertView, AppView } from '@/lib/view';

vi.mock('@/components/Shell', () => ({ useStore: () => ({ token: 'store' }) }));

const at = '2026-12-24T03:00:00.000Z';
function render(paused: boolean, changes: Partial<AppView> = {}, alerts: Pick<AlertView, 'kind' | 'appId'>[] = []) {
  const app: AppView = {
    id: 'orders', name: 'Orders', colour: 'canary', customersNotice: true, practiceMode: null, heldSince: null,
    open: 3, sending: 0, needsYou: 1, lastStatus: 503, oldestOpen: at, nextTry: at, lastHold: null, acceptedLate: 0,
    rateLimited: false, extraFailed: 0, dismissed: 0, rejectionVersion: '', rejectedAsOf: null, ...changes,
  };
  return renderToStaticMarkup(createElement(AppCopies, { apps: [app], at, paused, alerts }));
}

test.each([null, at])('a paused worker queues deliveries even with heldSince = %s', (heldSince) => {
  const html = render(true, { heldSince });
  expect(html).toContain('Saved here until we are sending again');
  expect(html).not.toMatch(/Sending now|Checking it now|on the way/);
  expect(html).toContain('Turned down 1 event');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Try now/);
});

test('a rate limit disables Try now until the app can be tried again', () => {
  expect(render(false, { rateLimited: true })).toMatch(/<button[^>]*disabled[^>]*>Try now/);
  expect(render(false)).not.toContain('disabled');
});

test('a failed extra copy is separate from the original acceptance', () => {
  const html = render(false, { open: 0, needsYou: 0, extraFailed: 1, lastStatus: 422 });
  expect(html).toContain('1 extra copy');
  expect(html).toContain('app=orders&amp;state=extra_failed');
  expect(html).not.toMatch(/Nothing waiting|Turned down 1 event/);
});

test('an app with nothing left says only that', () => {
  const html = render(false, { open: 0, needsYou: 0, lastStatus: 200 });
  expect(html).toContain('Nothing waiting or turned down');
  expect(html).not.toContain('everything');
});

test('an app whose events she handled herself is not marked as having them', () => {
  const html = render(false, { open: 0, needsYou: 0, dismissed: 1, lastStatus: 422 });
  expect(html).toContain('Nothing waiting or turned down.');
  expect(html).not.toMatch(/Has everything|<svg/);
});

test('the number of late events leads to exactly those', () => {
  const html = render(false, { open: 0, needsYou: 0, lastStatus: 200, acceptedLate: 7 });
  expect(html).toMatch(/<a href="\/w\/store\/events\?app=orders&amp;state=late">7 events<\/a> accepted late in the last 7 days/);
  expect(render(false, { acceptedLate: 0 })).not.toContain('state=late');
});

// One event is enough for the alert, and not for a hold.
test.each(['refusing', 'overdue'] as const)('a row never says "on the way" under a headline that says %s', (kind) => {
  const html = render(false, { open: 1, needsYou: 0, lastStatus: 401 }, [{ kind, appId: 'orders' }]);
  expect(html).toContain('1 event safe here');
  expect(html).toContain('Last answer: 401 Unauthorized.');
  expect(html).not.toContain('on the way');
  expect(render(false, { open: 1 }, [{ kind, appId: 'analytics' }])).toContain('on the way');
  expect(render(false, { open: 0, needsYou: 0 }, [{ kind, appId: 'orders' }])).not.toContain('safe here');
});
