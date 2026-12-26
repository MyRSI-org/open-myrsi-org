/**
 * What the browser and the server both hold about a Star Comms command. Imports nothing, so either program may use it.
 * The words of the Owner API (star-comms.org/api-docs.html) and, for the length, of its published client library.
 */

/** The three kinds of ACARS alert, mildest first. The shard reads an alert with NO type as an emergency, so one is always sent. */
export const STARCOMMS_ALERT_TYPES = ['non-emergency', 'emergency', 'critical'] as const;
export type StarCommsAlertType = typeof STARCOMMS_ALERT_TYPES[number];

/** What the picker opens on, and what an alert from a tab older than the picker is sent as. */
export const STARCOMMS_DEFAULT_ALERT_TYPE: StarCommsAlertType = 'non-emergency';

/** The longest ACARS alert a shard takes. */
export const STARCOMMS_ACARS_MAX_CHARS = 280;

/** The `code` on a command the shard may have carried out without telling us: never "it did not happen". */
export const STARCOMMS_UNCONFIRMED = 'STARCOMMS_UNCONFIRMED';

export function isStarCommsAlertType(v: unknown): v is StarCommsAlertType {
    return (STARCOMMS_ALERT_TYPES as readonly unknown[]).includes(v);
}

/** What became of the old net in a move: the new one is on by then, whichever this says. */
export type StarCommsOldNet = 'left' | 'refused' | 'unconfirmed';
