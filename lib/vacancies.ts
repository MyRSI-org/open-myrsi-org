// A position's WANT and advertising, a vacancy's own facts, and the score an application stores when it is filed.
// Pure: no database, no clock (callers pass the time), no I/O. The bounds the database holds (028's
// hr_job_postings_vacancy_check and personnel_positions_want_check) live in lib/peopleOps.ts; the caps below are
// the writers' own, tighter than the CHECKs.
//
// A vacancy INHERITS its requirements from the position it names: they are read live from the position, never copied
// onto the vacancy, so a changed bar is every open vacancy's bar at once. The vacancy's own text lines are shown and
// never checked ("Not checked"); a legacy vacancy that names no position keeps its text and is checked against
// nothing.

import {
    POSITION_ADVERTISE, VACANCY_COMMITMENT_MAX, VACANCY_MODES, VACANCY_READER_LABEL_MAX, type PositionAdvertise,
} from './peopleOps.js';
import { stripHtmlSingleLine } from './textSanitize.js';
import type { MeetResult } from './structure/requirements.js';

export type VacancyMode = typeof VACANCY_MODES[number];

/** WANT: the most a position is typed to want. Null is "No cap", never zero. */
export const POSITION_WANT_MAX = 999;
/** A vacancy's seats: null reads as the position's open count. */
export const VACANCY_SEATS_MAX = 999;

export const VACANCY_NEEDS_POSITION = 'A vacancy names a position. Choose one.';
export const VACANCY_NAMED_WORDS = 'Applications name this vacancy. Close it instead.';
export const VACANCY_UNAVAILABLE = 'That vacancy is not available.';

/** The advertising a stranger's door lists. */
export const PUBLIC_ADVERTISE: readonly PositionAdvertise[] = Object.freeze(['external', 'both'] as const);
export const isPublicAdvertise = (v: unknown): boolean => v === 'external' || v === 'both';

const wholeIn = (v: unknown, min: number, max: number): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

/** WANT as sent: undefined = not sent, null = No cap, else a whole number 1 to POSITION_WANT_MAX. Throws the words. */
export function parseWant(raw: unknown): number | null | undefined {
    if (raw === undefined || raw === null) return raw;
    if (!wholeIn(raw, 1, POSITION_WANT_MAX)) throw new Error(`Wanted is a whole number from 1 to ${POSITION_WANT_MAX}, or no cap.`);
    return raw;
}

/** Advertising as sent: undefined = not sent, else one of none, internal, external, both. Throws the words. */
export function parseAdvertise(raw: unknown): PositionAdvertise | undefined {
    if (raw === undefined) return undefined;
    if (typeof raw !== 'string' || !(POSITION_ADVERTISE as readonly string[]).includes(raw)) {
        throw new Error('Advertise is not at all, internally, externally or both.');
    }
    return raw as PositionAdvertise;
}

export interface VacancyFieldsInput {
    mode?: unknown;
    seats?: unknown;
    closesAt?: unknown;
    commitment?: unknown;
    readerLabel?: unknown;
}

/** A key is present only when it was sent. */
export interface VacancyColumns {
    mode?: VacancyMode;
    seats?: number | null;
    closes_at?: string | null;
    commitment?: string | null;
    reader_label?: string | null;
}

/** A free line as sent: undefined = not sent, null or blank = none, else one line of at most `max` characters. */
function lineOf(raw: unknown, max: number, words: string): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    if (typeof raw !== 'string') throw new Error(words);
    const v = stripHtmlSingleLine(raw, 100_000);
    if (Array.from(v).length > max) throw new Error(words);
    return v.length > 0 ? v : null;
}

/**
 * A vacancy's own facts as sent (only the keys sent come back). Refused, never repaired: a mode off the list, seats
 * outside 1 to VACANCY_SEATS_MAX, a closing time that is not a date or not after `nowMs`, a commitment over
 * VACANCY_COMMITMENT_MAX characters, a reader's label over VACANCY_READER_LABEL_MAX. Throws the words.
 */
export function parseVacancyFields(raw: VacancyFieldsInput, nowMs: number): VacancyColumns {
    const out: VacancyColumns = {};
    if (raw.mode !== undefined) {
        if (typeof raw.mode !== 'string' || !(VACANCY_MODES as readonly string[]).includes(raw.mode)) {
            throw new Error('A vacancy is open to applications or by nomination.');
        }
        out.mode = raw.mode as VacancyMode;
    }
    if (raw.seats !== undefined) {
        if (raw.seats !== null && !wholeIn(raw.seats, 1, VACANCY_SEATS_MAX)) throw new Error(`Seats is a whole number from 1 to ${VACANCY_SEATS_MAX}.`);
        out.seats = raw.seats;
    }
    if (raw.closesAt !== undefined) {
        if (raw.closesAt === null || raw.closesAt === '') {
            out.closes_at = null;
        } else {
            const t = typeof raw.closesAt === 'string' ? Date.parse(raw.closesAt) : NaN;
            if (!Number.isFinite(t)) throw new Error('The closing date is not a date.');
            if (t <= nowMs) throw new Error('The closing date has to be in the future.');
            out.closes_at = new Date(t).toISOString();
        }
    }
    const commitment = lineOf(raw.commitment, VACANCY_COMMITMENT_MAX, `The commitment is at most ${VACANCY_COMMITMENT_MAX} characters.`);
    if (commitment !== undefined) out.commitment = commitment;
    const label = lineOf(raw.readerLabel, VACANCY_READER_LABEL_MAX, `The label is at most ${VACANCY_READER_LABEL_MAX} characters.`);
    if (label !== undefined) out.reader_label = label;
    return out;
}

/** What an application stores at filing (hr_applications.match_met / match_total): both null when nothing is checked. */
export interface StoredMatch {
    match_met: number | null;
    match_total: number | null;
}

/**
 * The score an application keeps from the moment it is filed, the same one the recruiter sees: how many parts of the
 * position's bar the applicant met, of how many. Advice only. A vacancy naming no position, or a bar with no parts,
 * checks nothing: both null ("Not checked"), never "0 of 0".
 */
export function storedMatchOf(result: MeetResult | null): StoredMatch {
    if (!result || result.of === 0) return { match_met: null, match_total: null };
    return { match_met: result.met, match_total: result.of };
}
