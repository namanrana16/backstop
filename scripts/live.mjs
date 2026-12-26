#!/usr/bin/env node
// Checks a deployed Backstop the way a visitor would use it, for as little as possible: one practice store, used again
// each time and emptied afterwards, and one burst of 100 that serves four checks. docs/LIVE-TESTS.md has the costs.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const LIVE = 'https://backstop-webhooks.vercel.app';
const RUNS_A_DAY = 3;
const USAGE = `Usage: npm run live                     looks only: 5 requests, stores nothing
       npm run live -- full             the whole story, about 3 minutes
       npm run live -- full --keep      and leaves its events there, to try on a phone
Options: --url http://localhost:3000    another address
         --anyway                       more than ${RUNS_A_DAY} full runs in 24 hours`;
/** The store, so that a run doesn't use up another of the 30 that one connection gets in 24 hours. Not in git. */
const STATE = new URL('../.live-test.json', import.meta.url);
const DAY = 24 * 60 * 60 * 1000;
/** A full run needs about 60. A mistake here must not go on asking all night. */
const MOST_REQUESTS = 120;
const ASK_EVERY_MS = 4_000;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { url: { type: 'string', default: LIVE }, keep: { type: 'boolean' }, anyway: { type: 'boolean' }, help: { type: 'boolean' } },
});
const site = options.url.replace(/\/$/, '');

let requests = 0;
let failures = 0;
let stopping = false;

function check(what, ok, found) {
  if (!ok) failures += 1;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `. Found: ${JSON.stringify(found)}`}`);
}

async function call(path, { method = 'GET', json, headers, body, always } = {}) {
  if (stopping && !always) throw new Error('You stopped it.');
  if (requests >= MOST_REQUESTS && !always) throw new Error(`Stopped after ${MOST_REQUESTS} requests, to spare the free plan.`);
  requests += 1;
  const response = await fetch(path.startsWith('http') ? path : site + path, {
    method,
    redirect: 'manual',
    headers: { ...(json && { 'content-type': 'application/json' }), ...headers },
    body: json ? JSON.stringify(json) : body,
    signal: AbortSignal.timeout(45_000),
  });
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch { /* A page, or an error from the host. */ }
  // A limit is an answer. Going on would only use up more of it.
  if (response.status === 429 && !always) throw new Error(`${hidden(method, path)} answered 429: ${data?.error ?? 'too many requests'}`);
  return { status: response.status, headers: response.headers, text, data };
}

/** What was asked, without the token that would open the store. */
const hidden = (method, path) => `${method} ${path.replace(/[0-9a-f]{40}/, '…')}`;

/** For what must work before the next step makes sense. */
async function must(path, init) {
  const answer = await call(path, init);
  if (answer.status !== 200 || !answer.data) throw new Error(`${hidden(init?.method ?? 'GET', path)} answered ${answer.status}: ${answer.data?.error ?? answer.text.slice(0, 120)}`);
  return answer.data;
}

async function look() {
  console.log(`\nIs it up? ${site}`);
  const front = await call('/');
  check('the front page opens', front.status === 200 && front.text.includes('Open a practice store'), front.status);
  const policy = front.headers.get('content-security-policy') ?? '';
  check('it can\'t be framed, and tells no other site its links', policy.includes("frame-ancestors 'none'") && front.headers.get('referrer-policy') === 'no-referrer',
    { policy: policy.slice(0, 80), referrer: front.headers.get('referrer-policy') });
  const health = await call('/api/health');
  check('the worker was heard from in the last minute', health.status === 200 && health.data?.ok === true, [health.status, health.text.slice(0, 80)]);
  check('a store that doesn\'t exist is a 404', (await call(`/api/w/${'0'.repeat(40)}/now`)).status === 404);
  check('so is an address that doesn\'t exist', (await call(`/in/${'0'.repeat(40)}`, { method: 'POST', json: {} })).status === 404);
  check('an old practice address answers without an error of ours', (await call(`/w/${'0'.repeat(40)}`)).status < 500);
}

/** By address, so that trying this on localhost doesn't lose the live store. */
function readState() {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8'));
  } catch {
    return {};
  }
}

async function openStore(token) {
  if (token) {
    const { status } = await call(`/api/w/${token}/now`);
    if (status === 200) return token;
    // Only a store that is gone is worth another one. Anything else is a fault to look at.
    if (status !== 404) throw new Error(`The store from last time answered ${status}.`);
  }
  return (await must('/api/workspaces', { method: 'POST' })).token;
}

async function story(token) {
  const at = (path) => `/api/w/${token}${path}`;
  const now = () => must(at('/now'));
  const press = (path, json) => must(at(path), { method: 'POST', json });
  /** Asks until `done`, or gives back how things stand after `seconds`. */
  const until = async (seconds, done) => {
    for (const end = Date.now() + seconds * 1000; ; await sleep(ASK_EVERY_MS)) {
      const view = await now();
      if (done(view) || Date.now() > end) return view;
    }
  };
  const orders = (view) => view.apps[0];
  const analytics = (view) => view.apps[1];
  const setOrders = async (mode) => must(at(`/practice/apps/${orders(await now()).id}`), { method: 'PATCH', json: { mode } });

  await press('/practice/reset');

  console.log('\nOrders app is down for 20 seconds, and nobody does anything');
  const outage = await press('/practice/outage');
  check('all 8 events are accepted by Backstop', outage.accepted.length === 8, outage.refused);
  let view = await now();
  check('Orders app has them waiting', orders(view).open > 0, orders(view).open);
  view = await until(75, (v) => orders(v).open === 0 && orders(v).lastHold);
  check('they all arrive by themselves', orders(view).open === 0 && orders(view).needsYou === 0, [orders(view).open, orders(view).needsYou]);
  check('it says how long deliveries were on hold, and for how many', orders(view).lastHold?.waited > 0, orders(view).lastHold);
  check('it names the customers to write to', view.followUp.people.length > 0 && view.followUp.outstanding === 0, view.followUp.people.length);

  console.log('\nWhat happened to one of them');
  const event = await must(at(`/events/${outage.accepted[0]}`));
  const [first, second] = event.deliveries;
  const answers = first.attempts.map(({ status }) => status);
  check('every try is there: some 503, then 200', answers.includes(503) && answers.includes(200) && first.tries === answers.length, answers);
  check('each with how long it took', first.attempts.every(({ durationMs, finishedAt }) => durationMs !== null && finishedAt), first.attempts.length);
  check('Analytics app got it once, before Orders app was back', second.tries === 1 && second.state === 'accepted' && second.attempts[0].finishedAt < first.attempts.find(({ status }) => status === 200)?.finishedAt,
    [second.tries, second.state, second.attempts[0]?.finishedAt]);

  console.log('\n100 events in 10 seconds, while Orders app turns them down');
  await setOrders('turning_down');
  const burst = await press('/practice/burst');
  check('every accepted event is in the database', burst.accepted > 0 && burst.saved === burst.accepted, burst);
  check('all 100 are accepted', burst.accepted === 100, burst.refused);
  const told = (v) => v.inbox.filter(({ text }) => text.includes('turned down'));
  view = await until(60, (v) => orders(v).needsYou === burst.accepted && told(v).length > 0);
  check('all of them need her, and none is given up', orders(view).needsYou === burst.accepted, orders(view).needsYou);
  check('Analytics app took them all meanwhile', analytics(view).open === 0 && analytics(view).needsYou === 0, [analytics(view).open, analytics(view).needsYou]);
  check('the alert has the right number', view.alerts.find(({ kind }) => kind === 'turned_down')?.count === burst.accepted, view.alerts.map(({ kind, count }) => [kind, count]));
  // It goes out 15 seconds after the first one was turned down, so on a slow day it may count fewer than all.
  check('she got one message, not one for each event', told(view).length === 1, told(view).length);
  check('alerts do not contain the private workspace link', view.inbox.every(({ text }) => !text.includes(token)));
  const [safe] = told(view)[0]?.text.match(/\/open\/\S+$/) ?? ['/open/missing'];
  const stranger = await call(safe);
  check('the link in the alert tells a stranger nothing', stranger.status === 200 && !stranger.text.includes(token), [stranger.status, safe]);
  const remembered = await call(at('/remember'), { method: 'POST', json: {} });
  const back = await call(safe, { headers: { cookie: remembered.headers.get('set-cookie')?.split(';')[0] ?? '' } });
  check('and leads a device that opened the store straight to it', back.status === 307 && back.headers.get('location') === `/w/${token}`, back.status);
  const script = await call(safe, { headers: { cookie: remembered.headers.get('set-cookie')?.split(';')[0] ?? '', 'sec-fetch-dest': 'empty' } });
  check('but not a script that fetches it', script.status === 200 && !script.text.includes(token), script.status);

  console.log('\nOrders app is fixed, and one press gets them back');
  await setOrders('working');
  const { sent } = await press(`/apps/${orders(view).id}/send-all-again`, { version: orders(view).rejectionVersion });
  check('all are sent again', sent === burst.accepted, sent);
  await sleep(10_000);
  view = await until(45, (v) => orders(v).open === 0);
  check('none is left', orders(view).open === 0 && orders(view).needsYou === 0, [orders(view).open, orders(view).needsYou]);
  check('they are counted apart from the outage', orders(view).lastHold?.later === burst.accepted, orders(view).lastHold);
  const { events } = await must(at('/events'));
  const again = await must(at(`/events/${events[0].id}`));
  check('the one we looked at went to Analytics app only once', again.deliveries[0].tries === 2 && again.deliveries[1].tries === 1, again.deliveries.map(({ tries }) => tries));

  console.log('\nOrders app refuses with 401');
  await setOrders('refusing');
  await press('/practice/send', { kind: 'payment' });
  view = await until(30, (v) => v.alerts.some(({ kind }) => kind === 'refusing'));
  check('she is told of the 401 while the event stays safe', view.alerts.some(({ kind, status }) => kind === 'refusing' && status === 401) && orders(view).open === 1, view.alerts.map(({ kind }) => kind));
  await setOrders('working');
  const tried = await press(`/apps/${orders(view).id}/try-now`);
  // Our own next try may have got there first.
  check('"Try now" sends it', tried.sent === 1 || orders(await now()).open === 0, tried);
  view = await until(30, (v) => orders(v).open === 0 && !v.alerts.length);
  check('it is accepted, and the alert closes', orders(view).open === 0 && !view.alerts.length, [orders(view).open, view.alerts.length]);

  console.log('\nWhat comes in from outside');
  const setup = await call(at('/setup'));
  const { sources } = setup.data;
  const source = (kind) => sources.find((one) => one.kind === kind);
  const post = (kind, raw, headers) => call(source(kind).address, { method: 'POST', body: raw, headers: { 'content-type': 'application/json', ...headers } });
  const raw = JSON.stringify({ id: `evt_${randomUUID()}`, type: 'payment_intent.succeeded', data: { object: {} } });
  // The site's time, not this computer's: a signature more than five minutes off is refused.
  const seconds = Math.floor(Date.parse(setup.headers.get('date')) / 1000);
  const sign = (secret) => ({ 'stripe-signature': `t=${seconds},v1=${createHmac('sha256', secret).update(`${seconds}.${raw}`).digest('hex')}` });
  check('a payment signed with another secret is refused', (await post('stripe', raw, sign('whsec_wrong'))).status === 401);
  const once = await post('stripe', raw, sign(source('stripe').secret));
  const twice = await post('stripe', raw, sign(source('stripe').secret));
  check('the same payment sent twice is one event', once.status === 200 && twice.data?.repeat === true && once.data?.id === twice.data?.id, [once.status, twice.data]);
  check('it is kept exactly as it came', (await call(at(`/events/${once.data?.id}/body`))).text === raw);
  check('a compressed body is refused, not kept unreadable', (await post('custom', gzipSync(raw), { 'content-encoding': 'gzip' })).status === 415);
  const key = { 'idempotency-key': randomUUID() };
  const custom = await post('custom', raw, key);
  check('a changed body cannot reuse a Custom key', custom.status === 200 && (await post('custom', '{}', key)).status === 409);
  const history = (await now()).refused ?? [];
  check('a later good payment leaves the refused request visible', history.some((r) => r.kind === 'stripe' && r.signatureAt));
  check('compression refusal is visible in Now', history.some((r) => r.kind === 'custom' && r.compressedAt));
}

async function full() {
  const state = readState();
  const mine = state[site] ?? { runs: [] };
  const recent = mine.runs.filter((at) => Date.parse(at) > Date.now() - DAY);
  if (recent.length >= RUNS_A_DAY && !options.anyway) throw new Error(`There were ${recent.length} full runs in the last 24 hours. Add --anyway if you mean it.`);
  const token = await openStore(mine.token);
  state[site] = { token, runs: [...recent, new Date().toISOString()] };
  writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`);
  const link = `${site}/w/${token}`;
  // Ctrl+C lets the request on its way finish, and then the store is emptied like after any other failure.
  process.once('SIGINT', () => {
    stopping = true;
    console.log('\nStopping, and emptying the store. This can take 20 seconds.');
  });
  try {
    await story(token);
  } finally {
    if (options.keep && !stopping) console.log(`\nIts events are still there. Open this on your phone and your laptop: ${link}\nPress "Start over" in Practice when you are done.`);
    else await empty(token, link);
  }
}

/** Never throws, so that what went wrong before it is still said. */
async function empty(token, link) {
  const status = await call(`/api/w/${token}/practice/reset`, { method: 'POST', always: true }).then((answer) => answer.status, (error) => error.message);
  if (status === 200) return console.log('\nThe store is empty again.');
  failures += 1;
  console.log(`\nThe store could not be emptied (${status}). Press "Start over" in it: ${link}`);
}

async function main() {
  const [what = 'look', ...rest] = positionals;
  if (options.help || rest.length || !['look', 'full'].includes(what)) return console.log(USAGE);
  await look();
  if (failures) throw new Error('It is not well, so nothing more was tried.');
  if (what === 'full') await full();
}

await main().catch((error) => {
  failures += 1;
  console.error(`\nStopped: ${error.message}`);
});
console.log(`\n${failures ? `${failures} FAILED` : 'All passed'}. ${requests} requests from here.`);
process.exitCode = failures ? 1 : 0;
