import { QUIET_DAYS, type AllianceReading, type AllianceStanding, type TermKind, type TermState } from '../../../../lib/alliances';

/**
 * The Alliances kit parts' pure rules (Alliances 1b, 1c, 1d, 1k, 1q): the two scales' words and hues, how long a standing has
 * held, how silence ages, what crosses the boundary per day, and what each term is. No React, so each rule is tested on its
 * own. Standing and reading wear the fixed status hues, never a module colour and never the accent: an org that reads Hostile
 * in Intelligence reads Avoid here in the same risk hue.
 */

export type AllianceHue = 'ok' | 'warn' | 'risk' | 'quiet';

/** The agreed standing (bilateral; both orgs see it), in the board's word. */
export const STANDING_WORD: Readonly<Record<AllianceStanding, { readonly word: string; readonly hue: AllianceHue }>> = Object.freeze({
    Alliance: { word: 'Allied', hue: 'ok' },
    Neutral: { word: 'Neutral', hue: 'quiet' },
    Rivalry: { word: 'Rival', hue: 'risk' },
});

/** Our reading (unilateral and private; the partner never sees it): four words that say what to do (1c). */
export const READING_WORD: Readonly<Record<AllianceReading, { readonly word: string; readonly hue: AllianceHue; readonly says: string }>> = Object.freeze({
    working_well: { word: 'Working well', hue: 'ok', says: 'Keep the terms, offer more' },
    no_opinion: { word: 'No opinion', hue: 'quiet', says: 'Nothing has happened either way' },
    needs_attention: { word: 'Needs attention', hue: 'warn', says: 'Raise it, or narrow the sharing scope' },
    avoid: { word: 'Avoid', hue: 'risk', says: 'Members are told; sharing cannot be signed' },
});

export const isStanding = (v: unknown): v is AllianceStanding => typeof v === 'string' && Object.prototype.hasOwnProperty.call(STANDING_WORD, v);
export const isReading = (v: unknown): v is AllianceReading => typeof v === 'string' && Object.prototype.hasOwnProperty.call(READING_WORD, v);

const DAY_MS = 86_400_000;

/** Whole days from `then` to `now`; null for a date that cannot be read or lies ahead. */
export function daysSince(then: Date | string | null | undefined, now: Date): number | null {
    if (then === null || then === undefined) return null;
    const t = (then instanceof Date ? then : new Date(then)).getTime();
    if (!Number.isFinite(t) || t > now.getTime()) return null;
    return Math.floor((now.getTime() - t) / DAY_MS);
}

/** Whole calendar months (UTC) from `then` to `now`: 12 Jul to 11 Aug is 0, to 12 Aug is 1. */
export function calendarMonths(then: Date, now: Date): number {
    const m = (now.getUTCFullYear() - then.getUTCFullYear()) * 12 + (now.getUTCMonth() - then.getUTCMonth());
    return Math.max(0, now.getUTCDate() < then.getUTCDate() ? m - 1 : m);
}

/** How long a standing has held, short ("12 d", "14 mo", "3 yr") and in full for a screen reader. */
export function standingAgeWords(since: Date | string | null | undefined, now: Date): { readonly short: string; readonly full: string } | null {
    const days = daysSince(since, now);
    if (days === null || since === null || since === undefined) return null;
    if (days < 1) return { short: 'today', full: 'since today' };
    const months = calendarMonths(since instanceof Date ? since : new Date(since), now);
    if (months < 1) return { short: `${days} d`, full: `for ${days} ${days === 1 ? 'day' : 'days'}` };
    if (months < 24) return { short: `${months} mo`, full: `for ${months} ${months === 1 ? 'month' : 'months'}` };
    const years = Math.floor(months / 12);
    return { short: `${years} yr`, full: `for ${years} years` };
}

/** A month of silence is amber; a quarter (QUIET_DAYS) fades to nothing. */
export const CONTACT_AMBER_DAYS = 30;

export type ContactTone = 'fresh' | 'ageing' | 'quiet' | 'never';
export interface ContactStain {
    readonly tone: ContactTone;
    /** 0 fresh green to 1 amber: how far the hue has moved by a month. */
    readonly warmth: number;
    /** Full through the first month, then fading to 0 at a quarter: how much of the stain is left. */
    readonly strength: number;
}

/**
 * The stain for days since the last contact (null: never). Fresh is green, a month is amber, a quarter fades to nothing:
 * the hue moves over the first month at full strength (so a month reads amber, as 1b draws it), then the stain fades out
 * over the next two.
 */
export function contactStainOf(days: number | null): ContactStain {
    if (days === null || !Number.isFinite(days)) return { tone: 'never', warmth: 0, strength: 0 };
    const d = Math.max(0, days);
    const warmth = Math.min(1, d / CONTACT_AMBER_DAYS);
    const strength = d <= CONTACT_AMBER_DAYS ? 1 : Math.max(0, 1 - (d - CONTACT_AMBER_DAYS) / (QUIET_DAYS - CONTACT_AMBER_DAYS));
    const tone: ContactTone = d >= QUIET_DAYS ? 'quiet' : d >= CONTACT_AMBER_DAYS ? 'ageing' : 'fresh';
    return { tone, warmth: Math.round(warmth * 1000) / 1000, strength: Math.round(strength * 1000) / 1000 };
}

/** The words beside the stain: "just now", "2h ago", "38d ago", "6 mo ago", "never". */
export function contactWords(at: Date | string | null, now: Date): string {
    if (at === null) return 'never';
    const t = (at instanceof Date ? at : new Date(at)).getTime();
    if (!Number.isFinite(t)) return 'never';
    const ms = Math.max(0, now.getTime() - t);
    const hours = Math.floor(ms / 3_600_000);
    if (hours < 1) return 'just now';
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(ms / DAY_MS);
    if (days < 60) return `${days}d ago`;
    const months = Math.floor(days / 30.44);
    if (months < 24) return `${months} mo ago`;
    return `${Math.floor(months / 12)} yr ago`;
}

/** One day of what crossed the boundary with a partner: records we sent them, records they sent us. */
export interface FlowDay {
    /** The UTC day, `YYYY-MM-DD`. */
    readonly day: string;
    readonly sent: number;
    readonly received: number;
}

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

export interface FlowTooth {
    readonly day: string;
    readonly sent: number;
    readonly received: number;
    /** Each a share of the comb's half height, on ONE scale for both directions so the two compare. */
    readonly sentShare: number;
    readonly receivedShare: number;
}

/** The comb's teeth, on one shared scale; a day with nothing is a real zero the read found, drawn as nothing above the line. */
export function flowTeeth(days: readonly FlowDay[]): { readonly teeth: readonly FlowTooth[]; readonly sent: number; readonly received: number } {
    const rows = days.map((d) => ({ day: d.day, sent: count(d.sent), received: count(d.received) }));
    const top = Math.max(0, ...rows.map((r) => Math.max(r.sent, r.received)));
    const teeth = rows.map((r) => ({ ...r, sentShare: top === 0 ? 0 : r.sent / top, receivedShare: top === 0 ? 0 : r.received / top }));
    return { teeth, sent: rows.reduce((n, r) => n + r.sent, 0), received: rows.reduce((n, r) => n + r.received, 0) };
}

/** The comb's sentence: what crossed, both ways, over how many days. */
export function flowWords(sent: number, received: number, days: number): string {
    const span = `${days.toLocaleString('en-GB')} ${days === 1 ? 'day' : 'days'}`;
    if (sent === 0 && received === 0) return `Nothing crossed in ${span}`;
    return `${sent.toLocaleString('en-GB')} sent and ${received.toLocaleString('en-GB')} received in ${span}`;
}

/** Which way a term runs, from the reader's side: we give it, they give it, or both do. */
export type TermDirection = 'ours' | 'theirs' | 'both';
export const TERM_DIRECTION: Readonly<Record<TermDirection, { readonly arrow: string; readonly said: string }>> = Object.freeze({
    ours: { arrow: '→', said: 'We give them this' },
    theirs: { arrow: '←', said: 'They give us this' },
    both: { arrow: '↔', said: 'Both ways' },
});

/** Each term's name and what it does in the app (1k); a written term is two orgs' words, and the app is not watching. */
export const TERM_WORDS: Readonly<Record<TermKind, { readonly name: string; readonly effect: string }>> = Object.freeze({
    intel_exchange: { name: 'Intelligence exchange', effect: 'Records cross under the sharing agreement, at its scope and ceiling.' },
    partner_priority: { name: 'Queue priority', effect: 'A service request raised by their org lands as priority.' },
    kit_on_request: { name: 'Kit on request', effect: 'They may ask for kit from the stockrooms named here.' },
    wiki_pages: { name: 'Wiki pages', effect: 'They may read the pages named here, at their ceiling.' },
    allied_trade: { name: 'Allied trade', effect: 'Listings open to allies are open to them.' },
    joint_ops: { name: 'Joint operations', effect: 'Their members may take guest seats on an operation.' },
    hull_loans: { name: 'Hull loans', effect: 'Hulls marked loanable may be lent to their members.' },
    written: { name: 'Written term', effect: 'Two orgs agreed it. The app is not watching.' },
});

/** A term's state in words and its hue: waiting is warn, in force ok, every closed state quiet. */
export const TERM_STATE: Readonly<Record<TermState, { readonly word: string; readonly hue: AllianceHue }>> = Object.freeze({
    proposed: { word: 'Proposed', hue: 'warn' },
    in_force: { word: 'In force', hue: 'ok' },
    declined: { word: 'Declined', hue: 'quiet' },
    dropped: { word: 'Dropped', hue: 'quiet' },
    withdrawn: { word: 'Withdrawn', hue: 'quiet' },
    ended: { word: 'Ended', hue: 'quiet' },
});

/** The text class of each hue: the fixed status hues, quiet in dim (it clears 4.5:1 on the panel). */
export const HUE_TEXT: Readonly<Record<AllianceHue, string>> = Object.freeze({ ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', quiet: 'text-dim' });
export const HUE_DOT: Readonly<Record<AllianceHue, string>> = Object.freeze({ ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', quiet: 'bg-dim' });
