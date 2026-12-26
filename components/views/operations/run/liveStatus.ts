/**
 * The six live statuses (types.ts OperationLiveStatus; 015's element CHECK) and how they read; a glyph
 * and a word, and the status's own hue (colour is for status, Foundation 00).
 */

export const LIVE_STATUSES = ['Standby', 'Engaged', 'Holding', 'RTB', 'Disengaging', 'Regrouping'] as const;
export type LiveStatusWord = typeof LIVE_STATUSES[number];

export const isLiveStatusWord = (v: unknown): v is LiveStatusWord => typeof v === 'string' && (LIVE_STATUSES as readonly string[]).includes(v);

export const LIVE_STATUS_ICON: Readonly<Record<LiveStatusWord, string>> = Object.freeze({
    Standby: 'fa-hourglass-half', Engaged: 'fa-crosshairs', Holding: 'fa-hand', RTB: 'fa-house', Disengaging: 'fa-right-from-bracket', Regrouping: 'fa-people-group',
});

/** The checked status's skin, on the tokens. */
export const LIVE_STATUS_TONE: Readonly<Record<LiveStatusWord, string>> = Object.freeze({
    Standby: 'border-line-strong bg-well text-ink',
    Engaged: 'border-risk/50 bg-risk/10 text-risk',
    Holding: 'border-warn/50 bg-warn/10 text-warn',
    RTB: 'border-ok/45 bg-ok/10 text-ok',
    Disengaging: 'border-warn/40 bg-warn/8 text-warn',
    Regrouping: 'border-info/45 bg-info/10 text-info',
});

/** The word's text tone alone (a word on a row). */
export const LIVE_STATUS_TEXT: Readonly<Record<LiveStatusWord, string>> = Object.freeze({
    Standby: 'text-mute', Engaged: 'text-risk', Holding: 'text-warn', RTB: 'text-ok', Disengaging: 'text-warn', Regrouping: 'text-info',
});

/** A short form for the wall's narrow pills (1d: "STBY", "HOLD"); the full word is the radio's name. */
export const LIVE_STATUS_SHORT: Readonly<Record<LiveStatusWord, string>> = Object.freeze({
    Standby: 'Stby', Engaged: 'Engaged', Holding: 'Hold', RTB: 'RTB', Disengaging: 'Diseng.', Regrouping: 'Regroup',
});

/** A card or a row carrying a status (1c's formation cards, 1d's element rows): the status's own tint, quiet. */
export const LIVE_STATUS_CARD: Readonly<Record<LiveStatusWord, string>> = Object.freeze({
    Standby: 'border-line-strong bg-panel',
    Engaged: 'border-risk/40 bg-risk/5',
    Holding: 'border-warn/40 bg-warn/5',
    RTB: 'border-ok/35 bg-ok/5',
    Disengaging: 'border-warn/30 bg-warn/4',
    Regrouping: 'border-info/35 bg-info/5',
});
