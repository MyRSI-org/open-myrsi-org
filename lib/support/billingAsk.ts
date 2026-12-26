/** The word a fact the server could not read is stored as, and a figure it could not count reads as. Never blank, never 0. */
export const UNAVAILABLE = 'unavailable' as const;
export type Unavailable = typeof UNAVAILABLE;

/** The card as a state, never its number or its last four. not_billed: no subscription to charge. */
export const CARD_STATES = ['healthy', 'failing', 'expired', 'none', 'not_billed', UNAVAILABLE] as const;
export type CardState = (typeof CARD_STATES)[number];

/** A figure on the queue's head: a count, or unavailable when it could not be read. */
export type Figure = number | Unavailable;
