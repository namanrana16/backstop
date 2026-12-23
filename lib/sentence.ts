import type { AlertView, AppView, NowView } from './view';
import type { AlertKind } from './types';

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
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  409: 'Conflict', 410: 'Gone', 413: 'Content Too Large', 415: 'Unsupported Media Type', 422: 'Unprocessable Content',
  429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout',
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
  if (status !== null && status >= 300 && status < 400) return 'It has moved. Give us its new address.';
  return 'Check its address, and that it is running.';
}

const secondsBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 1000;
const others = (n: number) => (n > 0 ? `, and so ${n === 1 ? 'is 1 other app' : `are ${n} other apps`}` : '');
const them = (n: number) => (n === 1 ? 'It' : 'They');

export function workerPaused(view: Pick<NowView, 'at' | 'workerSeenAt'>) {
  return !view.workerSeenAt || secondsBetween(view.workerSeenAt, view.at) > WORKER_MISSING_SECONDS;
}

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
      detail: view.events ? `${count(view.events, 'event')} saved here, but there was nowhere to send ${view.events === 1 ? 'it' : 'them'}.` : 'Add one with the operator command in the README.',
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
    const open = appOf(refusing)?.open ?? 0;
    return {
      tone: 'needs_you',
      text: `${refusing.about} is answering ${statusText(refusing.status)}${others(moreRefusing.length)}.`,
      detail: `${open ? `${count(open, 'event')} safe here. ` : ''}${refusingAdvice(refusing.status)} We'll carry on by ourselves once it accepts one.`,
      alertId: refusing.id,
      appId: refusing.appId ?? undefined,
    };
  }

  const [overdue, ...moreOverdue] = alertsOf('overdue');
  const late = overdue && appOf(overdue);
  if (late?.oldestOpen) {
    return {
      tone: 'needs_you',
      text: `${late.name} hasn't taken ${count(late.open, 'event')} for over ${duration(secondsBetween(late.oldestOpen, at))}.`,
      detail: `${them(late.open)}'${late.open === 1 ? 's' : 're'} safe here and we keep trying. It needs a look.${moreOverdue.length ? ` ${count(moreOverdue.length, 'other app')} too.` : ''}`,
      alertId: overdue!.id,
      appId: late.id,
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

  const [signature] = alertsOf('signatures');
  if (signature) {
    return {
      tone: 'needs_you',
      text: `${count(signature.count, 'request')} to your ${signature.about} address had a signature that doesn't match.`,
      detail: `We turned ${signature.count === 1 ? 'it' : 'them'} away. If you changed the secret at ${signature.about}, change it here too.`,
      alertId: signature.id,
    };
  }
  const [large] = alertsOf('too_large');
  if (large) {
    return {
      tone: 'needs_you',
      text: `${count(large.count, 'request')} to your ${large.about} address ${large.count === 1 ? 'was' : 'were'} over 4 MB, so we couldn't keep ${large.count === 1 ? 'it' : 'them'}.`,
      detail: `Look for ${large.count === 1 ? 'it' : 'them'} in ${large.about}'s own list of deliveries.`,
      alertId: large.id,
    };
  }

  const held = apps.filter((app) => app.heldSince).sort((a, b) => a.heldSince!.localeCompare(b.heldSince!));
  if (held[0]) {
    const app = held[0];
    return {
      tone: 'waiting',
      text: `${app.name} isn't accepting events (${app.lastStatus ?? 'no answer'}).`,
      detail: `${count(app.open, 'event')} ${app.open === 1 ? 'is' : 'are'} safe here and will go out when it's back. You don't need to do anything. ${nextTryText(app, at)}${held.length > 1 ? ` ${count(held.length - 1, 'other app')} is waiting too.` : ''}`,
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

  const extra = apps.find((app) => app.extraFailed);
  if (extra) {
    return {
      tone: 'needs_you',
      text: `${extra.name} turned down ${count(extra.extraFailed, 'extra copy', 'extra copies')}.`,
      detail: 'The original deliveries were accepted. Review the attempts before sending another copy.',
    };
  }
  const back = apps.filter((app) => app.lastHold).sort((a, b) => b.lastHold!.to.localeCompare(a.lastHold!.to))[0];
  if (back?.lastHold) {
    const { from, to } = back.lastHold;
    const seconds = secondsBetween(from, to);
    const when = seconds < 120 ? `for ${duration(seconds)}` : `from ${clock(from)} to ${clock(to)}`;
    return {
      tone: 'back',
      text: `${back.name} is back. Deliveries were on hold ${when}.`,
      detail: `${count(back.acceptedLate, 'event')} arrived late in the last 24 hours. Nothing is outstanding.`,
    };
  }

  if (view.events === 0) {
    return { tone: 'empty', text: 'Nothing has arrived yet.', detail: 'Send a sample payment and watch where it goes.' };
  }
  return {
    tone: 'calm',
    text: 'All quiet.',
    detail: view.eventsToday
      ? `${count(view.eventsToday, 'event')} in the last 24 hours, all accepted.`
      : 'No events in the last 24 hours. Everything before that was accepted.',
  };
}

/** "Next try in 8 seconds", or that one is happening now. Never a countdown that has passed. */
export function nextTryText(app: Pick<AppView, 'nextTry' | 'sending' | 'heldSince'>, at: string): string {
  const [now, next] = app.heldSince ? ['Checking it now.', 'Next check in'] : ['Sending now.', 'Next try in'];
  if (!app.nextTry || app.sending > 0) return now;
  const seconds = secondsBetween(at, app.nextTry);
  return seconds < 1 ? now : `${next} ${duration(seconds)}.`;
}

/** The text sent to Riya's message address. It has to make sense on its own, in a phone notification. */
export function alertMessage(message: { kind: AlertKind; closing: boolean; about: string; last_status: number | null; count: number }): string {
  const { kind, closing, about, last_status: status, count: n } = message;
  const them = n === 1 ? 'it' : 'them';
  switch (kind) {
    case 'refusing':
      return closing
        ? `${about} has stopped answering ${statusText(status)}.`
        : `${about} is answering ${statusText(status)}. ${refusingAdvice(status)} ${count(n, 'event')} safe here.`;
    case 'turned_down':
      return closing
        ? `Nothing that ${about} turned down is left.`
        : `${about} turned down ${count(n, 'event')}${status ? ` with ${status}` : ''}. Fix the cause, then send ${them} again.`;
    case 'overdue':
      return closing
        ? `Nothing is overdue for ${about} any more.`
        : `${about} hasn't taken some events for over 30 minutes. ${count(n, 'event')} safe here.`;
    case 'signatures':
      return closing
        ? `Requests to your ${about} address are no longer being turned away.`
        : `We turned away ${count(n, 'request')} to your ${about} address: the signature doesn't match. If you changed the secret, change it here too.`;
    case 'too_large':
      return closing
        ? `No more requests over 4 MB to your ${about} address.`
        : `${count(n, 'request')} to your ${about} address ${n === 1 ? 'was' : 'were'} over 4 MB, so we couldn't keep ${them}. Look for ${them} in ${about}'s own list of deliveries.`;
    case 'held':
      return '';
  }
}
