import type { AlertKind, AttemptKind, DeliveryState, NoRoom, PracticeMode, Result, SourceKind } from './types';

// What the pages receive. Times are ISO text from the database clock.

export interface AppView {
  id: string;
  name: string;
  colour: string;
  customersNotice: boolean;
  practiceMode: PracticeMode | null;
  heldSince: string | null;
  lastStatus: number | null;
  /** Deliveries still on their way: waiting, or being sent. */
  open: number;
  sending: number;
  needsYou: number;
  rejectionVersion: string;
  /** When the newest of those that need her was turned down, to the microsecond. "I've handled these" gives it back. */
  rejectedAsOf: string | null;
  extraFailed: number;
  /** Events she said she handled herself. */
  dismissed: number;
  rateLimited: boolean;
  oldestOpen: string | null;
  nextTry: string | null;
  /** The latest hold that ended in the last 7 days. `waited` is how many of `acceptedLate` it held up. `later` is how many
   * of the rest were in trouble after it: see `inTroubleAfter`. */
  lastHold: { from: string; to: string; waited: number; later: number } | null;
  acceptedLate: number;
}

export interface AlertView {
  id: string;
  kind: AlertKind;
  appId: string | null;
  /** The app or source it is about. */
  about: string;
  status: number | null;
  count: number;
  openedAt: string;
  /** What the app said about the last event it turned down. */
  said: string | null;
  /** Which kind of sender, if it is about one. */
  sender: SourceKind | null;
  message: 'sent' | 'sending' | 'failing' | 'no_address' | 'cooldown' | 'stopped';
}

export interface Person {
  /** Tells two lines apart. Not for showing. */
  key: string;
  email: string | null;
  name: string | null;
  /** The orders in the state below. */
  orders: string[];
  /** Their other orders, each with its own state. */
  others: { order: string; state: Person['state'] }[];
  state: 'needs_you' | 'trying' | 'accepted';
  /** Whether any event of theirs that is still open has been answered, or failed, at least once. */
  tried: boolean;
  status: number | null;
  acceptedAt: string | null;
  app: string;
  events: number;
}

export interface FollowUp {
  people: Person[];
  outstanding: number;
  late: number;
  /** Delayed events in which we could read no customer. */
  unnamed: number;
}

export interface NowView {
  at: string;
  name: string;
  practice: boolean;
  workerSeenAt: string | null;
  apps: AppView[];
  alerts: AlertView[];
  followUp: FollowUp;
  events: number;
  eventsToday: number;
  /** An active setup issue can clear before the next sweep. The request still failed. */
  refused: { source: string; kind: SourceKind; signatureAt: string | null; compressedAt: string | null; stillCompressed: boolean }[];
  /** Of those, the ones that some app never accepted: she handled them herself, or that app was removed. */
  dismissedToday: number;
  /** Whether there is any such event, however old. Then it can't be said that everything arrived. */
  dismissed: boolean;
  /** Events that arrived before there was any app to send them to. */
  unsent: number;
  /** The latest times when our own database was out of reach. Senders may have been refused then. */
  gaps: { from: string; to: string }[];
  /** Whether some of what was refused has to be sent again by hand: GitHub doesn't do it by itself. */
  resendGitHub: boolean;
  /** When an event was last turned away because a practice store had no room, if that was within the hour. */
  turnedAway: { at: string; why: NoRoom } | null;
  inbox: { id: string; text: string; receivedAt: string }[];
}

/** What one app turned down and still doesn't have. `asOf` is when the newest of them was, to the microsecond. */
export interface TurnedDown {
  count: number;
  asOf: string | null;
}

export interface EventRow {
  id: string;
  type: string;
  source: SourceKind;
  receivedAt: string;
  customerName: string | null;
  customerEmail: string | null;
  orderRef: string | null;
  deliveries: { appId: string; app: string; colour: string; state: DeliveryState; status: number | null; late: boolean; acceptedAt: string | null; removed: boolean }[];
}

export interface AttemptView {
  number: number;
  kind: AttemptKind;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  status: number | null;
  result: Result | 'unknown' | null;
  error: string | null;
  response: string;
}

export interface DeliveryView {
  id: string;
  appId: string;
  app: string;
  colour: string;
  state: DeliveryState;
  nextTry: string | null;
  acceptedAt: string | null;
  dismissedAt: string | null;
  version: string;
  held: boolean;
  /** The app was removed since. What it was sent stays on record, and nothing more can be done for it. */
  removed: boolean;
  /** The latest ones. `tries` counts them all. */
  attempts: AttemptView[];
  tries: number;
}

export interface EventView extends Omit<EventRow, 'deliveries'> {
  at: string;
  size: number;
  repeats: number;
  headers: Record<string, string>;
  deliveries: DeliveryView[];
}
