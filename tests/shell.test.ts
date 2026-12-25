import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { isTyping, RequestError, useOffline } from '@/components/live';
import { Stale } from '@/components/Stale';

describe('the line that says the page is old', () => {
  const at = '2026-12-24T03:00:05.000Z';
  const render = (offline: boolean, error?: RequestError) =>
    renderToStaticMarkup(createElement(Stale, { at, offline, error })).replaceAll('&#x27;', "'");

  test('offline, with no request having failed', () => {
    expect(render(true)).toMatch(/role="status"[^>]*>You're offline\. This is how things stood at .+:05\. It updates by itself when you're back\. Pages open again then too\./);
  });
  test('offline is said first, whatever failed before', () => {
    expect(render(true, new RequestError(503, 'Down.'))).toContain("You're offline.");
  });
  test('a failed request, and one that is not tried again', () => {
    expect(render(false, new RequestError(0, 'x'))).toMatch(/Can't reach Backstop\..*Trying again\./);
    expect(render(false, new RequestError(429, 'x'))).toMatch(/Too many requests\..*Trying again\./);
    expect(render(false, new RequestError(400, 'Bad search.'))).toMatch(/Can't reach Backstop\..*Bad search\./);
  });
  test('nothing when all is well', () => expect(render(false)).toBe(''));
});

test('the server never says offline, so the first render in the browser matches it', () => {
  const Probe = () => String(useOffline());
  expect(renderToStaticMarkup(createElement(Probe))).toBe('false');
});

test.each([
  ['INPUT', false, true], ['TEXTAREA', false, true], ['SELECT', false, true], ['DIV', true, true],
  ['BODY', false, false], ['BUTTON', false, false], ['A', false, false],
])('a "/" typed in <%s contenteditable=%s> belongs to the field: %s', (tagName, isContentEditable, expected) => {
  expect(isTyping({ tagName, isContentEditable } as HTMLElement)).toBe(expected);
});
test('a key with no element behind it is not typing', () => expect(isTyping(null)).toBe(false));
