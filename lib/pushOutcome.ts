/**
 * What the web-push transport learned, per member, about one delivery.
 *
 * The emergency message's delivery table ("built from results already discarded") needs them back,
 * so the transport RETURNS this report and `notify()` hands it to the caller's `onSettled`
 * (lib/db/notifications.ts NotifyInput['push']). Nothing here is stored as a time: the EAM keeps a
 * state per member (lib/eam.ts eamPushStateOf), never when it happened.
 *
 * Plain module, no imports, so it compiles under both tsconfigs.
 */

export type PushUrgency = 'very-low' | 'low' | 'normal' | 'high';

/** Every urgency, in RFC order (for validating a value that arrives untyped). */
export const PUSH_URGENCIES: readonly PushUrgency[] = ['very-low', 'low', 'normal', 'high'];

/**
 * One member's result across every subscription the transport read for them.
 *   devices   subscriptions read for the member (0 = no push device);
 *   accepted  the push service took the message (2xx). Accepted is not "rang": it is what the
 *             service said, nothing more; gone the service answered 404/410, and this send
 *             deleted that subscription; failed any other refusal, a disallowed endpoint, a
 *             malformed row or a timeout. A settled member has accepted + gone + failed ===
 *             devices.
 */
export interface PushUserOutcome { devices: number; accepted: number; gone: number; failed: number }

/**
 * What one delivery learned. Every member whose subscriptions were read is in `byUser` (with
 * `devices: 0` when they have none); a member whose subscription read failed is in
 * `unreadUserIds` instead, and in no entry of `byUser`: the transport could not tell, so it says
 * nothing about them.
 */
export interface PushDeliveryReport { byUser: ReadonlyMap<number, PushUserOutcome>; unreadUserIds: readonly number[] }
