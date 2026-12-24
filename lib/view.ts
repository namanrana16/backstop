import type { AlertKind, AttemptKind, DeliveryState, PracticeMode, Result, SourceKind } from './types';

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
  /** The latest hold that ended in the last 7 days. */
  lastHold: { from: string; to: string } | null;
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
  /** Of those, the ones she handled herself for some app. */
  dismissedToday: number;
  /** Events that arrived before there was any app to send them to. */
  unsent: number;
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
  deliveries: { appId: string; app: string; colour: string; state: DeliveryState; status: number | null; late: boolean; acceptedAt: string | null }[];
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
  lastTriedAt: string | null;
  held: boolean;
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
