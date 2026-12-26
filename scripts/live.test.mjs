import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOKEN = 'a'.repeat(40);

/** Runs a copy against a made-up site, so that its notes about past runs land in a folder of its own. */
async function run(t, args, { answer, notes }) {
  const asked = [];
  const site = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    const [status, body] = answer(request.method, request.url) ?? healthy(request.url);
    response.writeHead(status, { 'content-security-policy': "frame-ancestors 'none'", 'referrer-policy': 'no-referrer' });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise((ready) => site.listen(0, '127.0.0.1', ready));
  t.after(() => site.close());
  const url = `http://127.0.0.1:${site.address().port}`;

  const folder = mkdtempSync(join(tmpdir(), 'live-'));
  mkdirSync(join(folder, 'scripts'));
  copyFileSync(fileURLToPath(new URL('./live.mjs', import.meta.url)), join(folder, 'scripts/live.mjs'));
  const file = join(folder, '.live-test.json');
  if (notes) writeFileSync(file, JSON.stringify({ [url]: notes }));

  const child = spawn(process.execPath, [join(folder, 'scripts/live.mjs'), ...args, '--url', url]);
  let output = '';
  child.stdout.on('data', (part) => (output += part));
  child.stderr.on('data', (part) => (output += part));
  const code = await new Promise((done) => child.on('close', done));
  return { asked, output, code, notes: () => JSON.parse(readFileSync(file, 'utf8'))[url] };
}

function healthy(url) {
  if (url === '/') return [200, 'Open a practice store'];
  if (url === '/api/health') return [200, { ok: true }];
  return [404, {}];
}
const nothing = () => undefined;
const asksToChange = ({ asked }) => asked.filter((line) => !line.startsWith('GET') && !line.includes('/in/000'));

test('without "full" it only looks', async (t) => {
  const result = await run(t, [], { answer: nothing });
  assert.equal(result.code, 0, result.output);
  assert.equal(result.asked.length, 5);
  assert.deepEqual(asksToChange(result), []);
});

test('a site that is not well gets no events', async (t) => {
  const result = await run(t, ['full'], { answer: (_, url) => (url === '/api/health' ? [503, { ok: false }] : undefined) });
  assert.equal(result.code, 1);
  assert.deepEqual(asksToChange(result), []);
});

test('a fourth full run in a day is refused, and yesterday\'s don\'t count', async (t) => {
  const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const refused = await run(t, ['full'], { answer: nothing, notes: { token: TOKEN, runs: [ago(1), ago(2), ago(23)] } });
  assert.match(refused.output, /3 full runs in the last 24 hours/);
  assert.deepEqual(asksToChange(refused), []);
  const allowed = await run(t, ['full'], { answer: nothing, notes: { token: TOKEN, runs: [ago(1), ago(2), ago(25)] } });
  assert.doesNotMatch(allowed.output, /last 24 hours/);
});

test('a store that answers with an error isn\'t swapped for a new one', async (t) => {
  const result = await run(t, ['full'], { answer: (_, url) => (url.includes(TOKEN) ? [500, {}] : undefined), notes: { token: TOKEN, runs: [] } });
  assert.match(result.output, /answered 500/);
  assert.deepEqual(asksToChange(result), []);
});

test('a refusal stops it at once, and the store is still emptied', async (t) => {
  const outage = `POST /api/w/${TOKEN}/practice/outage`;
  const reset = `POST /api/w/${TOKEN}/practice/reset`;
  const result = await run(t, ['full'], {
    answer: (method, url) => {
      if (url === '/api/workspaces') return [200, { token: TOKEN }];
      if (`${method} ${url}` === reset) return [200, {}];
      if (`${method} ${url}` === outage) return [429, { error: 'Too many.' }];
    },
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /429: Too many/);
  assert.deepEqual(asksToChange(result), ['POST /api/workspaces', reset, outage, reset]);
  assert.equal(result.notes().token, TOKEN);
  assert.equal(result.notes().runs.length, 1);
});

test('if the store can\'t be emptied, it fails and says where to do it, and why it stopped', async (t) => {
  const result = await run(t, ['full'], {
    answer: (_, url) => (url === '/api/workspaces' ? [200, { token: TOKEN }] : url.endsWith('/reset') ? [500, { error: 'Broken.' }] : undefined),
  });
  assert.equal(result.code, 1);
  assert.match(result.output, /could not be emptied \(500\).*\/w\/a{40}/);
  assert.match(result.output, /Stopped: POST .*reset answered 500: Broken/);
});

test('load fails when only some events were accepted, even if every accepted id is confirmed', async (t) => {
  const seen = new Set();
  const site = createServer((req, res) => {
    const key = req.headers['idempotency-key'];
    const repeat = seen.has(key);
    req.resume();
    if (key.endsWith('-1')) res.writeHead(429).end('{}');
    else {
      seen.add(key);
      res.end(JSON.stringify({ id: key, repeat }));
    }
  });
  await new Promise((ready) => site.listen(0, '127.0.0.1', ready));
  t.after(() => site.close());
  const address = `http://127.0.0.1:${site.address().port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL('./load.mjs', import.meta.url)), address, '--count', '2', '--at-once']);
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  const code = await new Promise((done) => child.on('close', done));
  assert.equal(code, 1, output);
  assert.match(output, /found: 1/);
  assert.match(output, /missing or unconfirmed: 0/);
});
