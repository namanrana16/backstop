#!/usr/bin/env node
// Sends many events to a Custom receiving address, then checks that each accepted one was kept.
// Usage: node scripts/load.mjs <address> [--count 100] [--seconds 10 | --at-once]
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const USAGE = 'Usage: node scripts/load.mjs <address> [--count 100] [--seconds 10 | --at-once]';
const ANSWER_LIMIT_MS = 30_000;
const CHECKS_AT_A_TIME = 10;

function readOptions() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      count: { type: 'string', default: '100' },
      seconds: { type: 'string' },
      'at-once': { type: 'boolean', default: false },
    },
  });
  const [address] = positionals;
  const count = Number(values.count);
  const seconds = Number(values.seconds ?? 10);
  if (positionals.length !== 1 || !URL.canParse(address)) throw new Error('Give one receiving address.');
  if (!Number.isInteger(count) || count < 1) throw new Error('--count must be a whole number above 0.');
  if (!(seconds >= 0)) throw new Error('--seconds must be 0 or more.');
  if (values['at-once'] && values.seconds !== undefined) throw new Error('Use --seconds or --at-once, not both.');
  return { address, count, seconds: values['at-once'] ? 0 : seconds };
}

async function post(address, event) {
  const started = performance.now();
  try {
    const response = await fetch(address, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/json', 'idempotency-key': event.key },
      body: event.body,
      signal: AbortSignal.timeout(ANSWER_LIMIT_MS),
    });
    const text = await response.text();
    return { event, status: response.status, answer: parseJson(text), ms: performance.now() - started };
  } catch {
    return { event, status: null, answer: null, ms: performance.now() - started };
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function makeEvents(count) {
  const run = randomUUID();
  return Array.from({ length: count }, (_, n) => ({
    key: `load-${run}-${n}`,
    body: JSON.stringify({ type: 'load.test', run, number: n + 1 }),
  }));
}

function sendAll(address, events, seconds) {
  const gap = (seconds * 1000) / events.length;
  return Promise.all(
    events.map(async (event, index) => {
      await sleep(index * gap);
      return post(address, event);
    }),
  );
}

async function isKept(address, sent) {
  const again = await post(address, sent.event);
  const id = sent.answer?.id;
  return Boolean(id) && again.status === 200 && again.answer?.repeat === true && again.answer.id === id;
}

async function findMissing(address, accepted) {
  const missing = [];
  for (let start = 0; start < accepted.length; start += CHECKS_AT_A_TIME) {
    const group = accepted.slice(start, start + CHECKS_AT_A_TIME);
    const kept = await Promise.all(group.map((sent) => isKept(address, sent)));
    missing.push(...group.filter((_, i) => !kept[i]));
  }
  return missing;
}

function median(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function printResults(results) {
  const counts = new Map();
  for (const { status } of results) {
    const label = status === null ? 'no answer' : `status ${status}`;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  for (const [label, count] of counts) console.log(`  ${label}: ${count}`);
  const times = results.filter((r) => r.status !== null).map((r) => r.ms).sort((a, b) => a - b);
  if (times.length) console.log(`Answer time: median ${Math.round(median(times))} ms, slowest ${Math.round(times.at(-1))} ms`);
}

function printCheck(accepted, missing) {
  console.log(`Checked: sent each of the ${accepted} events answered 200 again with the same key,`);
  console.log('expecting repeat: true and the same id.');
  console.log(`  found: ${accepted - missing.length}`);
  console.log(`  missing or unconfirmed: ${missing.length}`);
  for (const { event } of missing.slice(0, 10)) console.log(`    ${event.key}`);
  console.log('Not checked: delivery to any app, or requests that were not answered 200.');
}

async function main() {
  const { address, count, seconds } = readOptions();
  console.log(`Sending ${count} events ${seconds ? `over ${seconds} s` : 'all at once'}.`);
  const results = await sendAll(address, makeEvents(count), seconds);
  printResults(results);
  const accepted = results.filter((r) => r.status === 200);
  const missing = await findMissing(address, accepted);
  printCheck(accepted.length, missing);
  const unanswered = results.some((r) => r.status === null);
  process.exitCode = missing.length || unanswered || !accepted.length ? 1 : 0;
}

main().catch((error) => {
  console.error(`${error.message}\n${USAGE}`);
  process.exitCode = 1;
});
