import { describe as group, expect, test } from 'vitest';
import { alertMessage, alsoHeld, describe, duration, gapText, holdSummary, nextTryText } from '@/lib/sentence';
import type { AlertView, AppView, NowView } from '@/lib/view';

const at = '2026-12-24T03:00:00.000Z';
const ago = (seconds: number) => new Date(Date.parse(at) - seconds * 1000).toISOString();
const clock = (iso: string) => iso.slice(11, 16);

const app = (changes: Partial<AppView> = {}): AppView => ({
  id: 'orders', name: 'Orders app', colour: 'canary', customersNotice: true, practiceMode: null, heldSince: null, lastStatus: 200,
  open: 0, sending: 0, needsYou: 0, dismissed: 0, extraFailed: 0, rejectionVersion: '0', rejectedAsOf: null, rateLimited: false, oldestOpen: null, nextTry: null, lastHold: null, acceptedLate: 0, ...changes,
});
const alert = (changes: Partial<AlertView>): AlertView => ({
  id: 'x', kind: 'refusing', appId: 'orders', about: 'Orders app', status: 401, count: 1, openedAt: ago(60), said: null, sender: null, message: 'sent', ...changes,
});
const view = (changes: Partial<NowView> = {}): NowView => ({
  at, name: 'Store', practice: true, workerSeenAt: ago(1), apps: [app()], alerts: [], events: 214, eventsToday: 214, dismissedToday: 0, unsent: 0, dismissed: false, gaps: [], resendGitHub: false, turnedAway: null, refused: [], inbox: [],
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

  test('is not calm while a full store turns events away, and says what helps', () => {
    const turnedAway = (why: 'store' | 'visitor' | 'everyone') => say({ turnedAway: { at: ago(120), why } });
    expect(turnedAway('store')).toMatchObject({ tone: 'needs_you', text: 'We turned an event away at 02:58: there was no room for it.' });
    expect(turnedAway('store').detail).toMatch(/practice store has too little room left.*Start over/);
    expect(turnedAway('visitor').detail).toMatch(/opened from your connection.*Start over/);
    expect(turnedAway('everyone').detail).not.toContain('Start over');
    // What an app turned down is about events we have, and can be acted on. It goes first.
    expect(say({ turnedAway: { at: ago(120), why: 'store' }, apps: [app({ needsYou: 1 })] }).text).toContain('turned down');
  });

  test('one refused request is no alarm once that sender got one through', () => {
    const refused = { source: 'Stripe', kind: 'stripe', signatureAt: ago(120), compressedAt: null, stillCompressed: false } as const;
    expect(say({ refused: [refused] }).tone).toBe('calm');
    expect(say({ refused: [{ ...refused, compressedAt: ago(120) }] }).tone).toBe('calm');
    const still = say({ refused: [refused, { ...refused, source: 'Shopify', signatureAt: null, compressedAt: ago(120), stillCompressed: true }] });
    expect(still).toMatchObject({ tone: 'needs_you', text: 'Shopify sent a compressed request at 02:58, so we refused it.' });
    expect(still.detail).toContain('without compression');
  });

  test('advice about a request we turned away can be followed', () => {
    const signature = alert({ kind: 'signatures', appId: null, about: 'Stripe', sender: 'stripe', status: null });
    expect(say({ alerts: [signature] }).detail).toMatch(/made up.*Practice.*Use your own script/);
    expect(say({ alerts: [signature], practice: false }).detail).toMatch(/changed the secret at Stripe.*whoever runs Backstop/);
    const large = alert({ kind: 'too_large', appId: null, about: 'GitHub', sender: 'github', status: null });
    expect(say({ alerts: [large] }).detail).toBe("Look for it in GitHub's own list of deliveries.");
    // Custom is her own script. It has no such list.
    expect(say({ alerts: [{ ...large, about: 'Till', sender: 'custom' }] }).detail).toBe('Whatever sent it was told so (413). Have it send less at a time.');
    expect(alertMessage({ kind: 'too_large', closing: false, about: 'Till', sender: 'custom', last_status: null, count: 2 })).not.toContain('own list');
  });

  test('does not call dismissed events accepted', () => {
    expect(say({ dismissedToday: 3 }).detail).toBe('214 events in the last 24 hours. 3 were marked as handled, and the rest were accepted.');
    expect(say({ events: 1, eventsToday: 1, dismissedToday: 1 }).detail).toBe('1 event in the last 24 hours. It was marked as handled.');
    expect(say({ eventsToday: 0 }).detail).toBe('No events in the last 24 hours. Nothing is waiting or needs you.');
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
    const refused = (status: number) => say({ apps: [{ ...down, lastStatus: status }], alerts: [alert({ status })] });
    expect(refused(401)).toMatchObject({ tone: 'needs_you', text: 'Orders app is answering 401 Unauthorized.' });
    expect(refused(401).detail).toContain('signing secret');
    expect(refused(404).detail).toContain('address');
    expect(refused(308).detail).toContain('moved');
    expect(refused(402)).toMatchObject({ tone: 'needs_you', text: 'Orders app is answering 402 Payment Required.' });
    expect(refused(402).detail).toContain('Its host has switched it off. Check the plan and the bill there.');
    expect(refused(421).text).toBe('Orders app is answering 421 Misdirected Request.');
    expect(refused(421).detail).toContain('Check its address');
  });

  test('says what a refusing app answers now, if that is something else', () => {
    const now = (lastStatus: number | null) => say({ apps: [app({ ...down, lastStatus })], alerts: [alert({})] });
    expect(now(503).text).toBe('Orders app was answering 401 Unauthorized. Now it answers 503 Service Unavailable.');
    expect(now(null).text).toBe("Orders app was answering 401 Unauthorized. Now it doesn't answer.");
    expect(now(503).detail).toContain('Check its signing secret.');
    expect(now(403).text).toBe('Orders app is answering 403 Forbidden.');
  });

  test('a held app that another one overshadows is still listed', () => {
    const other = app({ id: 'b', name: 'Analytics app', heldSince: ago(60), lastStatus: 503, open: 4 });
    const leads = view({ apps: [app({ needsYou: 1 }), other], alerts: [alert({ kind: 'turned_down', status: 422 })] });
    expect(alsoHeld(leads, describe(leads, clock)).map(({ id }) => id)).toEqual(['b']);
    // Not if the sentence, or a card, is already about it.
    const alone = view({ apps: [app(), other] });
    expect(alsoHeld(alone, describe(alone, clock))).toEqual([]);
    const carded = view({ ...leads, alerts: [...leads.alerts, alert({ id: 'y', kind: 'overdue', appId: 'b' })] });
    expect(alsoHeld(carded, describe(carded, clock))).toEqual([]);
    // Nothing is known for sure while our own worker is away.
    const paused = view({ ...leads, workerSeenAt: null });
    expect(alsoHeld(paused, describe(paused, clock))).toEqual([]);
  });

  test('asks for her when events are overdue, though the lane is only held', () => {
    const late = { ...down, oldestOpen: ago(34 * 60) };
    const { text, detail } = say({ apps: [late], alerts: [alert({ kind: 'overdue', count: 4 })] });
    expect(text).toBe("4 events are overdue for Orders app. The oldest has waited 34 minutes.");
    expect(detail).toContain('All 37 events still on the way are safe here');
  });

  test('counts what was turned down', () => {
    const turnedDown = { apps: [app({ needsYou: 3 })], alerts: [alert({ kind: 'turned_down', status: 422, count: 3 })] };
    expect(say(turnedDown)).toMatchObject({ text: 'Orders app turned down 3 events with 422.', detail: 'Fix the cause, then send them again.' });
  });

  test('leaves the status out when it is not known, instead of guessing', () => {
    expect(say({ apps: [app({ needsYou: 1, lastStatus: 200 })] }).text).toBe('Orders app turned down 1 event.');
  });

  test('says when an app that was down is back', () => {
    expect(say({ apps: [app({ lastHold: { from: ago(3600), to: ago(2400), waited: 37, later: 0 }, acceptedLate: 37 })] })).toMatchObject({
      tone: 'back', text: 'Orders app is back. Deliveries were on hold from 02:00 to 02:20.', detail: '37 events waited and were accepted late. Nothing is outstanding.',
    });
  });

  test('says when, if a short outage was days ago', () => {
    const from = 3 * 24 * 3600;
    expect(say({ apps: [app({ lastHold: { from: ago(from), to: ago(from - 22), waited: 8, later: 0 }, acceptedLate: 8 })] }).text)
      .toBe('Orders app is back. Deliveries were on hold for 22 seconds on 03:00.');
  });

  test('counts late events that the hold did not delay apart from those it did', () => {
    const detail = (waited: number, acceptedLate: number) =>
      say({ apps: [app({ lastHold: { from: ago(3600), to: ago(2400), waited, later: 0 }, acceptedLate })] }).detail;
    expect(detail(8, 108)).toBe('8 events waited and were accepted late. 100 others were accepted late at other times in the last 7 days. Nothing is outstanding.');
    expect(detail(1, 2)).toBe('1 event waited and was accepted late. 1 other was accepted late at another time in the last 7 days. Nothing is outstanding.');
    expect(detail(0, 3)).toBe('3 events were accepted late in the last 7 days. Nothing is outstanding.');
    expect(detail(0, 0)).toBe('Nothing is outstanding.');
  });

  test('leads with what went wrong last, and then the hold before it', () => {
    const last = (changes: Partial<NowView>, waited = 8, all = 108) =>
      say({ apps: [app({ lastHold: { from: ago(3600), to: ago(2400), waited, later: 100 }, acceptedLate: all })], ...changes });
    expect(last({})).toMatchObject({
      tone: 'back', text: 'Everything has arrived. 100 events reached Orders app late.',
      detail: 'Before that, deliveries were on hold from 02:00 to 02:20. 8 events waited and were accepted late. Nothing is outstanding.',
    });
    expect(last({ dismissed: true }).text).toBe('100 events reached Orders app late.');
    expect(last({}, 0, 100).detail).toBe('Before that, deliveries were on hold from 02:00 to 02:20. Nothing is outstanding.');
  });

  test('does not say an app is back if its last answer was no', () => {
    const back = app({ lastHold: { from: ago(3600), to: ago(2400), waited: 0, later: 0 }, dismissed: 1, lastStatus: 422 });
    expect(say({ apps: [back] }).text).not.toContain('back');
    expect(say({ apps: [{ ...back, lastStatus: 200 }] }).text).toContain('is back');
  });

  test('one late event is not "All quiet"', () => {
    expect(say({ apps: [app({ acceptedLate: 1 })] })).toMatchObject({
      tone: 'back', text: 'Everything has arrived. 1 event reached Orders app late.', detail: 'That was in the last 7 days. Nothing is outstanding.',
    });
    expect(say({ apps: [app({ acceptedLate: 1 }), app({ id: 'b', name: 'Analytics app', acceptedLate: 12 })] })).toMatchObject({
      text: 'Everything has arrived. 12 events reached Analytics app late.', detail: 'That was in the last 7 days. 1 other app took some events late. Nothing is outstanding.',
    });
  });

  test('does not say everything arrived if she dismissed something', () => {
    expect(say({ dismissed: true, apps: [app({ acceptedLate: 1, dismissed: 1 })] }).text).toBe('1 event reached Orders app late.');
  });

  test('one app being back does not hide what another took late', () => {
    const back = app({ id: 'b', name: 'Analytics app', lastHold: { from: ago(3600), to: ago(2400), waited: 4, later: 0 }, acceptedLate: 4 });
    expect(say({ apps: [app({ acceptedLate: 1 }), back] }).detail).toBe('4 events waited and were accepted late. 1 other app took some events late. Nothing is outstanding.');
    expect(say({ apps: [app(), { ...back, acceptedLate: 0 }] }).detail).toBe('Nothing is outstanding.');
    expect(say({ apps: [app({ acceptedLate: 1 }), { ...back, acceptedLate: 0 }] }).detail).toBe('1 other app took some events late. Nothing is outstanding.');
  });

  test('gives a short outage as a length, not as two equal times', () => {
    expect(say({ apps: [app({ lastHold: { from: ago(60), to: ago(38), waited: 8, later: 0 }, acceptedLate: 8 })] }).text).toBe('Orders app is back. Deliveries were on hold for 22 seconds.');
  });

  test('does not call events accepted when there was no app to accept them', () => {
    expect(say({ apps: [], events: 3, unsent: 3 })).toMatchObject({ text: 'No app is connected yet.', detail: '3 events saved here, but there was nowhere to send them.' });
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

test('an ending never hides what was turned down', () => {
  const ending = { kind: 'overdue' as const, closing: true, about: 'Orders app', last_status: null, count: 0 };
  expect(alertMessage(ending)).toBe('Nothing is overdue for Orders app any more.');
  expect(alertMessage({ ...ending, rejected: 1 })).toBe('Nothing is overdue for Orders app any more. But it turned down 1 event, which needs you.');
});

test('a time when our own database was out of reach says "may", and mentions GitHub only if there is something to resend', () => {
  const gaps = [{ from: '2026-12-24T09:00:00.000Z', to: '2026-12-24T09:20:00.000Z' }];
  expect(gapText({ gaps, resendGitHub: true }, clock)).toBe(
    "Backstop couldn't reach its own database from 09:00 to 09:20, so senders may have been refused. Stripe tries again by itself for days, and Shopify for about 4 hours. GitHub doesn't: resend from its list of recent deliveries.");
  expect(gapText({ gaps: [...gaps, ...gaps], resendGitHub: false }, clock)).toMatch(/from 09:00 to 09:20, and from 09:00 to 09:20, so .* about 4 hours\.$/);
});

test('the message after a hold, for one event and for thousands', () => {
  const hold = { about: 'Orders app', holds: 1, seconds: 1200, events: 1, accepted: 1, rejected: 0, open: 0, customers: 1, failing: 0 };
  expect(holdSummary(hold)).toBe('Orders app is back. It was on hold for 20 minutes. The event that waited is accepted now. 1 customer was affected and is on the follow-up list.');
  expect(holdSummary({ ...hold, accepted: 0, rejected: 1, customers: 0 })).toContain('The event that waited was turned down and needs you.');
  expect(holdSummary({ ...hold, events: 3000, accepted: 1500, rejected: 2, open: 1498, customers: 0 }))
    .toContain('Of 3,000 events that waited, 1,500 are accepted, 2 were turned down and need you and 1,498 are still on their way.');
});
