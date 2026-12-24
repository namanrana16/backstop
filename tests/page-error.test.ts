import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import PageError from '@/app/w/[ws]/error';

vi.mock('@/components/Shell', () => ({ useStore: () => ({ token: 'store' }) }));

test('a page that broke says what still works, and offers two ways on', () => {
  const html = renderToStaticMarkup(createElement(PageError));
  expect(html).toContain('This page couldn&#x27;t be shown');
  expect(html).toMatch(/<button[^>]*>Load it again/);
  expect(html).toContain('href="/w/store"');
  expect(html).toContain('href="/w/store/events"');
});
