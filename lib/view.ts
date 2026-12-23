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
  oldestOpen: string | null;
  nextTry: string | null;
  /** The latest hold that ended in the last 24 hours. */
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
  message: 'sent' | 'sending' | 'failing' | 'no_address';
}

export interface Person {
  email: string;
  name: string | null;
  orders: string[];
  state: 'needs_you' | 'trying' | 'accepted';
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
  inbox: { id: string; text: string; receivedAt: string }[];
}

export interface EventRow {
  id: string;
  type: string;
  source: SourceKind;
  receivedAt: string;
  customerName: string | null;
  customerEmail: string | null;
  orderRef: string | null;
  deliveries: { appId: string; app: string; colour: string; state: DeliveryState; status: number | null; delayed: boolean }[];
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
  lastTriedAt: string | null;
  held: boolean;
  attempts: AttemptView[];
}

export interface EventView extends Omit<EventRow, 'deliveries'> {
  at: string;
  size: number;
  repeats: number;
  headers: Record<string, string>;
  body: string;
  deliveries: DeliveryView[];
}
