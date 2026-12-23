import { describe as group, expect, test } from 'vitest';
import { alertMessage, describe, duration, nextTryText } from '@/lib/sentence';
import type { AlertView, AppView, NowView } from '@/lib/view';

const at = '2026-12-24T03:00:00.000Z';
const ago = (seconds: number) => new Date(Date.parse(at) - seconds * 1000).toISOString();
const clock = (iso: string) => iso.slice(11, 16);

const app = (changes: Partial<AppView> = {}): AppView => ({
  id: 'orders', name: 'Orders app', colour: 'canary', customersNotice: true, practiceMode: null, heldSince: null, lastStatus: 200,
  open: 0, sending: 0, needsYou: 0, extraFailed: 0, rejectionVersion: '0', rateLimited: false, oldestOpen: null, nextTry: null, lastHold: null, acceptedLate: 0, ...changes,
});
const alert = (changes: Partial<AlertView>): AlertView => ({
  id: 'x', kind: 'refusing', appId: 'orders', about: 'Orders app', status: 401, count: 1, openedAt: ago(60), said: null, message: 'sent', ...changes,
});
const view = (changes: Partial<NowView> = {}): NowView => ({
  at, name: 'Store', practice: true, workerSeenAt: ago(1), apps: [app()], alerts: [], events: 214, eventsToday: 214, unsent: 0, inbox: [],
  followUp: { people: [], outstanding: 0, late: 0, unnamed: 0 }, ...changes,
});
const say = (changes: Partial<NowView>) => describe(view(changes), clock);

const down = app({ heldSince: ago(120), lastStatus: 503, open: 37 });

group('the sentence', () => {
  test('is calm only when nothing at all is undelivered', () => {
    expect(say({})).toMatchObject({ tone: 'calm', text: 'All quiet.', detail: '214 events in the last 24 hours, all accepted.' });
    expect(say({ apps: [app(), app({ id: 'b', open: 1 })] }).tone).not.toBe('calm');
    expect(say({ apps: [app(), app({ id: 'b', needsYou: 1 })] }).tone).toBe('needs_you');
  });

  test('says so when our own worker is missing, before anything else', () => {
    expect(say({ workerSeenAt: ago(21), apps: [down] }).tone).toBe('paused');
    expect(say({ workerSeenAt: null }).tone).toBe('paused');
    expect(say({ workerSeenAt: ago(19) }).tone).toBe('calm');
  });

  test('tells her not to act while a lane is held', () => {
    const { tone, text, detail } = say({ apps: [down] });
    expect(tone).toBe('waiting');
    expect(text).toBe("Orders app isn't accepting events (503).");
    expect(detail).toContain("37 events are safe here and will go out when it's back. You don't need to do anything.");
  });

  test('asks for her when the app is refusing, with advice that fits the status', () => {
    expect(say({ apps: [down], alerts: [alert({})] })).toMatchObject({ tone: 'needs_you', text: 'Orders app is answering 401 Unauthorized.' });
    expect(say({ apps: [down], alerts: [alert({ status: 401 })] }).detail).toContain('signing secret');
    expect(say({ apps: [down], alerts: [alert({ status: 404 })] }).detail).toContain('address');
    expect(say({ apps: [down], alerts: [alert({ status: 308 })] }).detail).toContain('moved');
  });

  test('asks for her when events are overdue, though the lane is only held', () => {
    const late = { ...down, oldestOpen: ago(34 * 60) };
    expect(say({ apps: [late], alerts: [alert({ kind: 'overdue' })] }).text).toBe("Orders app hasn't taken 37 events for over 34 minutes.");
  });

  test('counts what was turned down', () => {
    const turnedDown = { apps: [app({ needsYou: 3 })], alerts: [alert({ kind: 'turned_down', status: 422, count: 3 })] };
    expect(say(turnedDown)).toMatchObject({ text: 'Orders app turned down 3 events with 422.', detail: 'Fix the cause, then send them again.' });
  });

  test('leaves the status out when it is not known, instead of guessing', () => {
    expect(say({ apps: [app({ needsYou: 1, lastStatus: 200 })] }).text).toBe('Orders app turned down 1 event.');
  });

  test('says when an app that was down is back', () => {
    expect(say({ apps: [app({ lastHold: { from: ago(3600), to: ago(2400) }, acceptedLate: 37 })] })).toMatchObject({
      tone: 'back', text: 'Orders app is back. Deliveries were on hold from 02:00 to 02:20.', detail: '37 events arrived late in the last 24 hours. Nothing is outstanding.',
    });
  });

  test('gives a short outage as a length, not as two equal times', () => {
    expect(say({ apps: [app({ lastHold: { from: ago(60), to: ago(38) }, acceptedLate: 8 })] }).text).toBe('Orders app is back. Deliveries were on hold for 22 seconds.');
  });

  test('does not call events accepted when there was no app to accept them', () => {
    expect(say({ apps: [], events: 3 })).toMatchObject({ text: 'No app is connected yet.', detail: '3 events saved here, but there was nowhere to send them.' });
    expect(say({ unsent: 3 }).text).toContain('3 events arrived before an app was connected.');
    expect(say({ unsent: 3, eventsToday: 0 }).tone).toBe('needs_you');
  });

  test('invites a first event into an empty store', () => {
    expect(say({ events: 0, eventsToday: 0 }).tone).toBe('empty');
  });
});

test('the next try is never a countdown that has passed', () => {
  expect(nextTryText({ nextTry: ago(-8), sending: 0, heldSince: null }, at)).toBe('Next try in 8 seconds.');
  expect(nextTryText({ nextTry: ago(5), sending: 0, heldSince: null }, at)).toBe('Sending now.');
  expect(nextTryText({ nextTry: ago(-60), sending: 1, heldSince: null }, at)).toBe('Sending now.');
});

test('durations read as people say them', () => {
  expect([1, 59, 60, 3599, 3600, 200_000].map(duration)).toEqual(['1 second', '59 seconds', '1 minute', '59 minutes', '1 hour', '2 days']);
});

test('a message makes sense on its own', () => {
  const message = { kind: 'turned_down' as const, closing: false, about: 'Orders app', last_status: 422, count: 1 };
  expect(alertMessage(message)).toBe('Orders app turned down 1 event with 422. Fix the cause, then send it again.');
  expect(alertMessage({ ...message, closing: true, count: 0 })).toBe('Nothing that Orders app turned down is left.');
});
