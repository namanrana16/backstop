import { randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Webhook } from 'standardwebhooks';
import { afterEach, expect, test } from 'vitest';
import type { Claimed } from '@/lib/engine/lane';
import { requestHeaders, send } from '@/lib/engine/send';
import { newSecret } from '@/lib/workspaces';

let server: Server | undefined;
afterEach(() => server?.close());

/** An app on this computer that answers however the test likes. */
async function listen(answer: (response: ServerResponse, body: string, headers: NodeJS.Dict<string | string[]>) => void): Promise<string> {
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    answer(response, Buffer.concat(chunks).toString(), request.headers);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks`;
}

const claimed = (changes: Partial<Claimed>): Claimed => ({
  deliveryId: randomUUID(), eventId: randomUUID(), attemptId: randomUUID(), leaseToken: randomUUID(), appId: randomUUID(), generation: 0, number: 3, kind: 'retry', startedAt: new Date(),
  url: null, signingSecret: newSecret(), sourceKind: 'stripe', type: 'payment_intent.succeeded', headers: { 'content-type': 'application/json' },
  body: Buffer.from('{"name":"Zoë"}'), ...changes,
});

test('an app gets the original bytes, and a signature the Standard Webhooks library accepts', async () => {
  let seen: { body: string; headers: NodeJS.Dict<string | string[]> } | undefined;
  const url = await listen((response, body, headers) => {
    seen = { body, headers };
    response.end('ok');
  });
  const delivery = claimed({ url });
  expect(await send(delivery, '')).toMatchObject({ status: 200, responseStart: Buffer.from('ok') });
  expect(seen!.body).toBe('{"name":"Zoë"}');
  expect(seen!.headers).toMatchObject({ 'webhook-id': delivery.eventId, 'backstop-attempt': '3', 'backstop-source': 'stripe' });
  expect(() => new Webhook(delivery.signingSecret).verify(seen!.body, seen!.headers as Record<string, string>)).not.toThrow();
});

test("the time an app checks is the database's, not this machine's", async () => {
  let sentAt: unknown;
  const url = await listen((response, _, headers) => {
    sentAt = headers['webhook-timestamp'];
    response.end();
  });
  await send(claimed({ url, startedAt: new Date('2026-12-24T03:00:00.900Z') }), '');
  expect(sentAt).toBe(String(Date.parse('2026-12-24T03:00:00Z') / 1000));
});

// 2 KB are kept. Reading on would fill the worker's memory, and hold the app's place for the whole 10 seconds.
test('an answer that never ends is cut off at once', async () => {
  const url = await listen((response) => {
    response.writeHead(200);
    const more = setInterval(() => response.write('x'.repeat(1024)), 5);
    response.on('close', () => clearInterval(more));
  });
  const answer = await send(claimed({ url }), '');
  expect(answer).toMatchObject({ status: 200 });
  expect(answer.responseStart).toHaveLength(2048);
  expect(answer.durationMs).toBeLessThan(2_000);
});

test('every try is signed with its own time, under the same id', () => {
  const delivery = claimed({});
  const [first, second] = [new Date(1_000_000), new Date(2_000_000)].map((startedAt) => requestHeaders({ ...delivery, startedAt }));
  expect(first!['webhook-id']).toBe(second!['webhook-id']);
  expect(first!['webhook-signature']).not.toBe(second!['webhook-signature']);
});

test('an event type that is not allowed in a header does not stop the delivery', async () => {
  const url = await listen((response) => response.end());
  expect((await send(claimed({ url, type: 'órden\ncreada' }), '')).status).toBe(200);
});

test('a yes still counts when the body after it breaks off', async () => {
  const url = await listen((response) => {
    response.writeHead(200, { 'content-length': '1000' });
    response.write('half');
    setTimeout(() => response.destroy(), 20);
  });
  expect((await send(claimed({ url }), '')).status).toBe(200);
});

test('redirects are reported, not followed', async () => {
  const url = await listen((response) => response.writeHead(302, { location: 'http://127.0.0.1:1/' }).end());
  expect((await send(claimed({ url }), '')).status).toBe(302);
});

test('only the start of a long answer is kept', async () => {
  const url = await listen((response) => response.end('x'.repeat(100_000)));
  expect((await send(claimed({ url }), '')).responseStart).toHaveLength(2048);
});

test('an app that cannot be reached is explained in words', async () => {
  const url = await listen(() => {});
  await new Promise((resolve) => server!.close(resolve));
  expect(await send(claimed({ url }), '')).toMatchObject({ status: null, error: 'Connection refused' });
});
