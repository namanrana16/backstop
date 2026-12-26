import type { AlertView, AppView, NowView } from './view';
import { readAnswer, RECORD_DAYS } from './engine/policy';
import type { AlertKind, NoRoom, SourceKind } from './types';

// Section 4 of the spec: the one sentence that says how things are. Pure, so every line can be tested.

export type Tone = 'paused' | 'needs_you' | 'waiting' | 'back' | 'calm' | 'empty';
export interface Sentence {
  tone: Tone;
  text: string;
  /** What it means for her. Shown smaller, underneath. */
  detail: string;
  /** The alert this is about, so the page doesn't list it a second time. */
  alertId?: string;
  /** The app a "Try now" or "Send again" button would act on. */
  appId?: string;
}

export const WORKER_MISSING_SECONDS = 20;

const STATUS_WORDS: Record<number, string> = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content',
  301: 'Moved Permanently', 302: 'Found', 307: 'Temporary Redirect', 308: 'Permanent Redirect',
  400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  409: 'Conflict', 410: 'Gone', 413: 'Content Too Large', 415: 'Unsupported Media Type', 421: 'Misdirected Request',
  422: 'Unprocessable Content', 423: 'Locked', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
};

export const statusText = (status: number | null) =>
  status === null ? 'no answer' : [status, STATUS_WORDS[status]].filter(Boolean).join(' ');

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

export function duration(seconds: number): string {
  if (seconds < 60) return count(Math.max(0, Math.round(seconds)), 'second');
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return count(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? count(hours, 'hour') : count(Math.floor(hours / 24), 'day');
}

/** What to do about an app that refuses events. */
export function refusingAdvice(status: number | null): string {
  if (status === 401 || status === 403) return 'Check its signing secret.';
  if (status === 402) return 'Its host has switched it off. Check the plan and the bill there.';
  if (status !== null && status >= 300 && status < 400) return 'It has moved. Give us its new address.';
  return 'Check its address, and that it is running.';
}

/**
 * How an app is refusing us. It may be answering something else by now, which doesn't mean that the
 * secret or address is right, so then we say both.
 */
function refusal(about: string, refusedWith: number | null, latest: number | null, andOthers = '') {
  const still = readAnswer(latest) === 'refusing';
  const status = still ? latest : refusedWith;
  const now = latest === null ? "it doesn't answer" : `it answers ${statusText(latest)}`;
  const text = still ? `${about} is answering ${statusText(status)}${andOthers}.` : `${about} was answering ${statusText(status)}. Now ${now}.`;
  return { still, status, text };
}

/** For times when our own database was out of reach. The worker saw it, not the site, so senders "may" have been refused. */
export function gapText({ gaps, resendGitHub }: Pick<NowView, 'gaps' | 'resendGitHub'>, clock: (iso: string) => string): string {
  const times = gaps.map(({ from, to }) => `from ${clock(from)} to ${clock(to)}`).join(', and ');
  const github = resendGitHub ? " GitHub doesn't: resend from its list of recent deliveries." : '';
  return `Backstop couldn't reach its own database ${times}, so senders may have been refused. Stripe tries again by itself for days, and Shopify for about 4 hours.${github}`;
}

const secondsBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 1000;
const others = (n: number) => (n > 0 ? `, and so ${n === 1 ? 'is 1 other app' : `are ${n} other apps`}` : '');

export function workerPaused(view: Pick<NowView, 'at' | 'workerSeenAt'>) {
  return !view.workerSeenAt || secondsBetween(view.workerSeenAt, view.at) > WORKER_MISSING_SECONDS;
}

const NO_ROOM: Record<NoRoom, string> = {
  store: 'This practice store has too little room left. Press "Start over" on the Practice panel to empty it.',
  visitor: 'The practice stores opened from your connection are full together. Press "Start over" in one of them.',
  everyone: 'All practice stores together are full. Try again later: old ones are cleared every hour.',
};

/** Custom is a script of her own, so it has no list to look in. */
const whereLargeOnesAre = (sender: SourceKind | null, about: string, n: number) => (sender === 'custom'
  ? 'Whatever sent it was told so (413). Have it send less at a time.'
  : `Look for ${n === 1 ? 'it' : 'them'} in ${about}'s own list of deliveries.`);

/** The first line that is true, in the order of the table in section 4. */
export function describe(view: NowView, clock: (iso: string) => string): Sentence {
  const lead = mainStatus(view, clock);
  if (!view.unsent || !view.apps.length) return lead;
  const text = `${count(view.unsent, 'event')} arrived before an app was connected.`;
  const detail = 'Ask the operator to choose an app and run backfill to send the saved events.';
  if (lead.tone === 'paused' || lead.tone === 'needs_you') {
    return { ...lead, detail: `${lead.detail} ${text} ${detail}` };
  }
  return { tone: 'needs_you', text, detail };
}

function mainStatus(view: NowView, clock: (iso: string) => string): Sentence {
  const { apps, at } = view;
  if (!apps.length) {
    return {
      tone: 'empty',
      text: 'No app is connected yet.',
      detail: view.unsent ? `${count(view.unsent, 'event')} saved here, but there was nowhere to send ${view.unsent === 1 ? 'it' : 'them'}.` : 'Add one with the operator command in the README.',
    };
  }
  if (workerPaused(view)) {
    return {
      tone: 'paused',
      text: 'Deliveries are paused on our side.',
      detail: 'New events are still being saved and will go out when this clears.',
    };
  }

  const alertsOf = (kind: AlertKind) => view.alerts.filter((alert) => alert.kind === kind);
  const appOf = (alert: AlertView) => apps.find((app) => app.id === alert.appId);

  const [refusing, ...moreRefusing] = alertsOf('refusing');
  if (refusing) {
    const app = appOf(refusing);
    const { still, status, text } = refusal(refusing.about, refusing.status, app ? app.lastStatus : refusing.status, others(moreRefusing.length));
    return {
      tone: 'needs_you',
      text,
      detail: `${app?.open ? `${count(app.open, 'event')} safe here. ` : ''}${refusingAdvice(status)} We'll carry on by ourselves once it accepts one.${!still && moreRefusing.length ? ` ${count(moreRefusing.length, 'other app')} ${moreRefusing.length === 1 ? 'is' : 'are'} refusing too.` : ''}`,
      alertId: refusing.id,
      appId: refusing.appId ?? undefined,
    };
  }

  const [overdue, ...moreOverdue] = alertsOf('overdue');
  const stuck = overdue && appOf(overdue);
  if (stuck?.oldestOpen) {
    return {
      tone: 'needs_you',
      text: `${count(overdue!.count, 'event')} ${overdue!.count === 1 ? 'is' : 'are'} overdue for ${stuck.name}. The oldest has waited ${duration(secondsBetween(stuck.oldestOpen, at))}.`,
      detail: `${stuck.open > overdue!.count ? `All ${count(stuck.open, 'event')} still on the way are` : stuck.open === 1 ? "It's" : "They're"} safe here and we keep trying. It needs a look.${moreOverdue.length ? ` ${count(moreOverdue.length, 'other app')} too.` : ''}`,
      alertId: overdue!.id,
      appId: stuck.id,
    };
  }

  const turnedDown = apps.filter((app) => app.needsYou > 0);
  if (turnedDown[0]) {
    const app = turnedDown[0];
    const alert = alertsOf('turned_down').find((candidate) => candidate.appId === app.id);
    return {
      tone: 'needs_you',
      text: `${app.name} turned down ${count(app.needsYou, 'event')}${alert?.status ? ` with ${alert.status}` : ''}.`,
      detail: `Fix the cause, then send ${app.needsYou === 1 ? 'it' : 'them'} again.${turnedDown.length > 1 ? ` ${count(turnedDown.length - 1, 'other app')} turned events down too.` : ''}`,
      alertId: alert?.id,
      appId: app.id,
    };
  }

  if (view.turnedAway) {
    return {
      tone: 'needs_you',
      text: `We turned an event away at ${clock(view.turnedAway.at)}: there was no room for it.`,
      detail: NO_ROOM[view.turnedAway.why],
    };
  }

  const [signature] = alertsOf('signatures');
  if (signature) {
    return {
      tone: 'needs_you',
      text: `${count(signature.count, 'request')} to your ${signature.about} address had a signature that doesn't match.`,
      detail: `We turned ${signature.count === 1 ? 'it' : 'them'} away. ${view.practice
        ? 'The secret of a practice store is made up. Copy it from Practice, then "Use your own script", and sign with it.'
        : `If you changed the secret at ${signature.about}, whoever runs Backstop has to change it here too.`}`,
      alertId: signature.id,
    };
  }
  const [large] = alertsOf('too_large');
  if (large) {
    return {
      tone: 'needs_you',
      text: `${count(large.count, 'request')} to your ${large.about} address ${large.count === 1 ? 'was' : 'were'} over 4 MB, so we couldn't keep ${large.count === 1 ? 'it' : 'them'}.`,
      detail: whereLargeOnesAre(large.sender, large.about, large.count),
      alertId: large.id,
    };
  }

  // Not every refusal: one forged request would alarm her for a day, with nothing she could do about it.
  const compressed = view.refused.find((sender) => sender.stillCompressed);
  if (compressed) {
    return {
      tone: 'needs_you',
      text: `${compressed.source} sent a compressed request at ${clock(compressed.compressedAt!)}, so we refused it.`,
      detail: "We keep the exact bytes, and your apps couldn't read those. Have it sent again without compression.",
    };
  }

  const held = apps.filter((app) => app.heldSince).sort((a, b) => a.heldSince!.localeCompare(b.heldSince!));
  if (held[0]) {
    const app = held[0];
    return {
      tone: 'waiting',
      text: heldText(app),
      detail: `${heldDetail(app, at)}${held.length > 1 ? ` ${count(held.length - 1, 'other app')} is waiting too.` : ''}`,
      appId: app.id,
    };
  }

  const waiting = apps.filter((app) => app.open > 0);
  if (waiting[0]) {
    const app = waiting.find((candidate) => candidate.lastStatus !== null && candidate.lastStatus >= 300) ?? waiting[0];
    return {
      tone: 'waiting',
      text: `${count(app.open, 'event')} on ${app.open === 1 ? 'its' : 'their'} way to ${app.name}.`,
      detail: nextTryText(app, at),
      appId: app.id,
    };
  }

  const late = apps.filter((app) => app.acceptedLate > 0).sort((a, b) => b.acceptedLate - a.acceptedLate);
  const othersLate = (n: number) => (n > 0 ? ` ${count(n, 'other app')} took some events late.` : '');
  // Not "everything", if something was dismissed: that one never arrived.
  const arrived = view.dismissed ? '' : 'Everything has arrived. ';
  // Its last answer may have been a no, to an event she has since handled herself.
  const back = apps.filter((app) => app.lastHold && (app.lastStatus ?? 0) >= 200 && app.lastStatus! < 300).sort((a, b) => b.lastHold!.to.localeCompare(a.lastHold!.to))[0];
  if (back?.lastHold) {
    const { from, to, waited, later } = back.lastHold;
    const seconds = secondsBetween(from, to);
    // Two equal times say nothing, so a short one is a length. An older one needs its date as well.
    const old = secondsBetween(to, at) > 24 * 60 * 60;
    const when = seconds < 120 ? `for ${duration(seconds)}${old ? ` on ${clock(from)}` : ''}` : `from ${clock(from)} to ${clock(to)}`;
    const lateBefore = lateText(waited, back.acceptedLate - later);
    if (later) {
      return {
        tone: 'back',
        text: `${arrived}${count(later, 'event')} reached ${back.name} late.`,
        detail: `Before that, deliveries were on hold ${when}. ${lateBefore}${othersLate(late.filter((app) => app !== back).length)} Nothing is outstanding.`.replace('  ', ' '),
      };
    }
    return {
      tone: 'back',
      text: `${back.name} is back. Deliveries were on hold ${when}.`,
      detail: `${lateBefore}${othersLate(late.filter((app) => app !== back).length)} Nothing is outstanding.`.trim(),
    };
  }
  if (late[0]) {
    return {
      tone: 'back',
      text: `${arrived}${count(late[0].acceptedLate, 'event')} reached ${late[0].name} late.`,
      detail: `That was in the last ${RECORD_DAYS} days.${othersLate(late.length - 1)} Nothing is outstanding.`,
    };
  }

  if (view.events === 0) {
    return { tone: 'empty', text: 'Nothing has arrived yet.', detail: 'Send a sample payment and watch where it goes.' };
  }
  return {
    tone: 'calm',
    text: 'All quiet.',
    detail: quietDetail(view),
  };
}

/** `waited` are those the last hold held up. The others were late for another reason, and must not pass for part of it. */
function lateText(waited: number, all: number): string {
  if (!all) return '';
  const others = all - waited;
  if (!waited) return `${count(all, 'event')} ${all === 1 ? 'was' : 'were'} accepted late in the last ${RECORD_DAYS} days.`;
  const lead = `${count(waited, 'event')} waited and ${waited === 1 ? 'was' : 'were'} accepted late.`;
  if (!others) return lead;
  return `${lead} ${count(others, 'other')} ${others === 1 ? 'was accepted late at another time' : 'were accepted late at other times'} in the last ${RECORD_DAYS} days.`;
}

export const heldText = (app: AppView) => `${app.name} isn't accepting events (${app.lastStatus ?? 'no answer'}).`;
export const heldDetail = (app: AppView, at: string) =>
  `${count(app.open, 'event')} ${app.open === 1 ? 'is' : 'are'} safe here and will go out when it's back. You don't need to do anything. ${nextTryText(app, at)}`;

function quietDetail({ eventsToday, dismissedToday }: NowView): string {
  if (!eventsToday) return 'No events in the last 24 hours. Nothing is waiting or needs you.';
  const events = `${count(eventsToday, 'event')} in the last 24 hours`;
  if (!dismissedToday) return `${events}, all accepted.`;
  if (dismissedToday === eventsToday) return `${events}. ${eventsToday === 1 ? 'It was' : 'All were'} marked as handled.`;
  // Not "you handled": it may have been whoever removed an app.
  return `${events}. ${dismissedToday.toLocaleString('en')} ${dismissedToday === 1 ? 'was' : 'were'} marked as handled, and the rest were accepted.`;
}

/** Apps on hold that neither the sentence nor a card mentions, because something else comes first. */
export function alsoHeld(view: NowView, sentence: Sentence): AppView[] {
  if (sentence.tone === 'paused') return [];
  const mentioned = new Set([sentence.appId, ...view.alerts.map((alert) => alert.appId)]);
  return view.apps.filter((app) => app.heldSince && !mentioned.has(app.id));
}

/** "Next try in 8 seconds", or that one is happening now. Never a countdown that has passed. */
export function nextTryText(app: Pick<AppView, 'nextTry' | 'sending' | 'heldSince'>, at: string): string {
  const [now, next] = app.heldSince ? ['Checking it now.', 'Next check in'] : ['Sending now.', 'Next try in'];
  if (!app.nextTry || app.sending > 0) return now;
  const seconds = secondsBetween(at, app.nextTry);
  return seconds < 1 ? now : `${next} ${duration(seconds)}.`;
}

export interface EndedHold {
  about: string;
  holds: number;
  /** All of them together. */
  seconds: number;
  /** The events that waited, and how each ended. */
  events: number;
  accepted: number;
  rejected: number;
  open: number;
  /** 0 as well when it is an app whose customers wouldn't notice. */
  customers: number;
  /** Newer events it hasn't taken, if it has taken nothing since. */
  failing: number;
}

/** The message after an outage that healed by itself. It asks nothing of her, but says whom it touched. */
export function holdSummary({ about, holds, seconds, events, accepted, rejected, open, customers, failing }: EndedHold): string {
  const long = holds === 1 ? `for ${duration(seconds)}` : `${holds} times, ${duration(seconds)} in all`;
  const touched = customers === 0 ? '' : customers === 1
    ? ' 1 customer was affected and is on the follow-up list.'
    : ` ${count(customers, 'customer')} were affected: they are on the follow-up list.`;
  const waited = `${whatWaited(events, accepted, rejected, open)}${touched}`;
  if (!failing) return `${about} is back. It was on hold ${long}. ${waited}`;
  return `${about} was on hold ${long}. ${waited} It isn't taking ${failing === 1 ? 'a newer event' : `${count(failing, 'newer event')}`}, and we keep trying.`;
}

function whatWaited(events: number, accepted: number, rejected: number, open: number): string {
  if (accepted === events) {
    return `${events === 1 ? 'The event that waited is' : events === 2 ? 'Both events that waited are' : `All ${count(events, 'event')} that waited are`} accepted now.`;
  }
  const parts = ([
    [accepted, 'is accepted', 'are accepted'],
    [rejected, 'was turned down and needs you', 'were turned down and need you'],
    [open, 'is still on its way', 'are still on their way'],
  ] as const).filter(([n]) => n > 0).map(([n, one, many]) => (events === 1 ? one : `${n.toLocaleString('en')} ${n === 1 ? one : many}`));
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return events === 1 ? `The event that waited ${list}.` : `Of ${count(events, 'event')} that waited, ${list}.`;
}

/** The text sent to Riya's message address. It has to make sense on its own, in a phone notification. */
export function alertMessage(message: { kind: AlertKind; closing: boolean; about: string; last_status: number | null; count: number; rejected?: number; latest?: number | null; proven?: boolean | null; sender?: SourceKind | null }): string {
  const { kind, closing, about, last_status: status, count: n, rejected = 0 } = message;
  const them = n === 1 ? 'it' : 'them';
  const refused = refusal(about, status, message.latest === undefined ? status : message.latest);
  switch (kind) {
    case 'refusing':
      return closing
        ? `${about} has stopped answering ${statusText(status)}.`
        : `${refused.text} ${refusingAdvice(refused.status)} ${count(n, 'event')} safe here.`;
    case 'turned_down':
      return closing
        ? `Nothing that ${about} turned down is left.`
        : `${about} turned down ${count(n, 'event')}${status ? ` with ${status}` : ''}. Fix the cause, then send ${them} again.`;
    case 'overdue':
      return closing
        ? `Nothing is overdue for ${about} any more.${rejected ? ` But it turned down ${count(rejected, 'event')}, which ${rejected === 1 ? 'needs' : 'need'} you.` : ''}`
        : `${about} hasn't taken ${count(n, 'event')} for over 30 minutes. ${n === 1 ? "It's" : "They're"} safe here and we keep trying. It needs a look.`;
    case 'signatures':
      return closing
        ? message.proven
          ? `Requests to your ${about} address are no longer being turned away.`
          : `Nothing with a matching signature has come to your ${about} address since we turned away ${count(n, 'request')}. Check that the secret here is the one ${about} shows.`
        : `We turned away ${count(n, 'request')} to your ${about} address: the signature doesn't match. If you changed the secret, change it here too.`;
    case 'too_large':
      return closing
        ? `No more requests over 4 MB to your ${about} address.`
        : `${count(n, 'request')} to your ${about} address ${n === 1 ? 'was' : 'were'} over 4 MB, so we couldn't keep ${them}. ${whereLargeOnesAre(message.sender ?? null, about, n)}`;
    case 'held':
      return '';
  }
}
