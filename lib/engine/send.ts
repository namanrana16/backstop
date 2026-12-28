import { createHmac } from 'node:crypto';
import type { Answer, Claimed } from './lane';
import type { SourceKind } from '../types';
import { TIMEOUT_MS } from './policy';

const RESPONSE_BYTES_KEPT = 2048;

/** Sections 13 and 14 of the spec. Sends one delivery and reports what came back. Never throws. */
export async function send(claimed: Claimed, publicUrl: string): Promise<Answer> {
  const started = performance.now();
  // One limit for everything: finding the address, connecting, headers and the start of the body.
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetch(claimed.url ?? `${publicUrl}/practice/app/${claimed.appId}`, {
      method: 'POST',
      headers: requestHeaders(claimed),
      body: new Uint8Array(claimed.body),
      redirect: 'manual',
      signal,
    });
    return {
      status: response.status,
      retryAfter: response.headers.get('retry-after'),
      responseStart: await readStart(response),
      durationMs: performance.now() - started,
    };
  } catch (error) {
    return { status: null, error: explain(error), durationMs: performance.now() - started };
  }
}

/**
 * The sender's own headers that say what happened, for a handler that was written for that sender. Each only from the
 * sender it belongs to: a Custom address needs no signature, and could otherwise pose as Shopify under ours.
 */
const PASSED_ON: Record<SourceKind, string[]> = {
  stripe: [],
  shopify: ['x-shopify-topic', 'x-shopify-shop-domain', 'x-shopify-api-version'],
  github: ['x-github-event'],
  custom: [],
};

/** Signed afresh for every try, in the Standard Webhooks format. An app refuses a time that is 5 minutes off, so it isn't this machine's. */
export function requestHeaders(claimed: Claimed): Record<string, string> {
  const timestamp = Math.floor(claimed.startedAt.getTime() / 1000);
  const passedOn = PASSED_ON[claimed.sourceKind].filter((name) => claimed.headers[name]).map((name) => [name, plain(claimed.headers[name]!)]);
  return {
    ...Object.fromEntries(passedOn),
    'content-type': plain(claimed.headers['content-type'] ?? 'application/json'),
    'user-agent': 'Backstop/1',
    'webhook-id': claimed.eventId,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': `v1,${sign(claimed.signingSecret, claimed.eventId, timestamp, claimed.body)}`,
    'backstop-source': claimed.sourceKind,
    'backstop-type': plain(claimed.type),
    'backstop-attempt': String(claimed.number),
  };
}

export function sign(secret: string, id: string, timestamp: number, body: Buffer): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest('base64');
}

/** Event types come from outside. A character that isn't allowed in a header would make every try fail. */
const plain = (value: string) => value.replace(/[^\x20-\x7e]/g, '?');

async function readStart(response: Response): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < RESPONSE_BYTES_KEPT) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
  } catch {
    // The status already told us what the app decided. A body that breaks off doesn't change it.
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, RESPONSE_BYTES_KEPT);
}

const EXPLANATIONS: Record<string, string> = {
  ECONNREFUSED: 'Connection refused',
  ECONNRESET: 'The connection was closed before an answer',
  ENOTFOUND: 'No server has this address',
  EAI_AGAIN: 'The address could not be looked up',
  EHOSTUNREACH: 'The server could not be reached',
  UND_ERR_SOCKET: 'The connection was closed before an answer',
  UND_ERR_CONNECT_TIMEOUT: 'No answer within 10 seconds',
  CERT_HAS_EXPIRED: "The server's certificate has expired",
  DEPTH_ZERO_SELF_SIGNED_CERT: "The server's certificate can't be trusted",
  ERR_TLS_CERT_ALTNAME_INVALID: "The server's certificate is for another address",
};

function explain(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown problem';
  if (error.name === 'TimeoutError') return 'No answer within 10 seconds';
  const cause = error.cause as { code?: string; message?: string } | undefined;
  return EXPLANATIONS[cause?.code ?? ''] ?? cause?.message ?? error.message;
}
