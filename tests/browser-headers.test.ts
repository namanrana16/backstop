import { unstable_doesMiddlewareMatch as runsFor } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { expect, test, vi } from 'vitest';
import config from '@/next.config';
import { config as where, proxy } from '@/proxy';

const policyOf = (response: Response) => response.headers.get('content-security-policy')!;
const visit = () => proxy(new NextRequest('https://backstop.test/w/secret'));

test('each page view gets its own nonce, and no script runs without it', () => {
  const [first, second] = [policyOf(visit()), policyOf(visit())];
  const nonce = /script-src 'nonce-([^']{20,})' 'strict-dynamic'(?:;|$)/;
  expect(first).toMatch(nonce);
  expect(first.match(nonce)![1]).not.toBe(second.match(nonce)![1]);
  expect(first).not.toMatch(/unsafe|\*|http/);
  for (const rule of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"]) expect(first).toContain(rule);
});

test('Next.js is told the nonce too, or its own scripts would be blocked', () => {
  const response = visit();
  expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(policyOf(response));
});

test.each([
  ['/', true], ['/w/secret', true], ['/w/secret/events/1', true], ['/w/secret/nothing-here', true], ['/nothing-here', true],
  ['/in/token', false], ['/api/w/secret/now', false], ['/practice/app/1', false], ['/_next/static/chunks/main.js', false],
])('%s has the policy: %s', (url, expected) => {
  expect(runsFor({ config: where, nextConfig: config, url })).toBe(expected);
});

test('only development allows eval and inline styles, for the tools it brings', () => {
  vi.stubEnv('NODE_ENV', 'development');
  expect(policyOf(visit())).toMatch(/'unsafe-eval'.*style-src 'self' 'unsafe-inline'/);
  vi.unstubAllEnvs();
});

test('every address keeps the workspace link to itself and is never framed or guessed at', async () => {
  const rules = await config.headers!();
  expect(rules).toEqual([{ source: '/:path*', headers: expect.arrayContaining([
    { key: 'Referrer-Policy', value: 'no-referrer' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
  ]) }]);
});
