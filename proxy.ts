import { randomBytes } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';

// "What browsers are told", in section 14 of the spec. Next.js calls this before it renders a page, reads the
// nonce out of the policy, and puts it on its own scripts. A script without it doesn't run.

export function proxy(request: NextRequest) {
  const nonce = randomBytes(18).toString('base64');
  const development = process.env.NODE_ENV === 'development';
  const policy = [
    "default-src 'self'",
    // On your own computer only: React uses eval to show where an error came from, and the Next.js
    // tools draw themselves with inline styles.
    `script-src 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    ...(development ? ["style-src 'self' 'unsafe-inline'"] : []),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  const headers = new Headers(request.headers);
  headers.set('content-security-policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  return response;
}

// Every page, also the one for an address that leads nowhere. Not where events arrive, the API, the practice
// apps or Next.js's own files: those have no scripts to allow, and shouldn't wait for this.
export const config = { matcher: ['/((?!in/|api/|practice/|_next/).*)'] };
