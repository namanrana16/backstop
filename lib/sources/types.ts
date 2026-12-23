import type { SourceKind } from '../types';

export interface Incoming {
  raw: Buffer;
  headers: Headers;
}

/** What we could read from an event. Every field may be missing. */
export interface Description {
  /** The sender's own id for this event, used to spot repeats. */
  id: string | null;
  type: string;
  customerName: string | null;
  customerEmail: string | null;
  orderRef: string | null;
}

export interface SourceAdapter {
  kind: SourceKind;
  /** Is this really from the sender? Works on the raw bytes, in constant time. */
  verify(incoming: Incoming, secret: string | null, now: Date): boolean;
  /** `body` is the parsed JSON, or undefined if it wasn't JSON. May throw on strange shapes. */
  describe(body: unknown, headers: Headers): Description;
  /** The headers this sender would add. Used for practice samples and tests. */
  sign(raw: Buffer, secret: string | null, now: Date, details: { id: string; type: string }): Record<string, string>;
}
