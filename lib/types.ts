// Words shared by the engine, the API and the pages. See section 2 of the spec.

export type SourceKind = 'stripe' | 'shopify' | 'github' | 'custom';
export type DeliveryState = 'waiting' | 'sending' | 'accepted' | 'needs_you' | 'dismissed';
export type AttemptKind = 'first' | 'retry' | 'probe' | 'resend';
export type Result = 'accepted' | 'slow_down' | 'turned_down' | 'refusing' | 'trouble';
/** Which limit on practice stores was reached: this store's, all of one visitor's, or everyone's together. */
export type NoRoom = 'store' | 'visitor' | 'everyone';
export type AlertKind = 'held' | 'refusing' | 'turned_down' | 'overdue' | 'signatures' | 'too_large';
export type PracticeMode = 'working' | 'failing' | 'slow' | 'timeout' | 'turning_down' | 'refusing';
