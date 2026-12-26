/**
 * Intelligence: the assessment AS ONE READER MAY SEE IT. Pure, and the only place the per-reader rule lives.
 *
 * One threat word per subject for the whole org, read from the subject's ONE intel_standings row (never recomputed here:
 * the arithmetic is lib/intelStanding.ts's, run by the store). Every surface (the Index, the dossier, the peek, the chip,
 * the request rail) reads that row through this function or through intel_index_page, which is this function in SQL, so no
 * two surfaces can disagree.
 *
 * "So long as the data is never spilled or sent to the browser when a user doesn't have access or clearance"); the word goes
 * to every reader who may open the subject; a LINE goes only to a reader who clears that line's level and markers; the
 * score, the confidence, the reporters, the next step, the clock, the hold and the decay path go only to a reader who clears
 * the WHOLE row (every line and what set the clock. An override's reason, who set it and when go only to a reader who clears
 * the override's level. Nothing withheld is counted here (the dossier says how many RECORDS are above the reader, never how
 * many lines). When the row was computed goes with the score: a reader who does not clear the whole row is not told when it
 * last moved (a record above them moves it).
 *
 * The request board: CLEAR and TRUSTED read UNKNOWN to anyone off the board. Off it, a subject that reads the positive half
 * is projected EXACTLY as the same subject reading UNKNOWN would be. The path, the clock, the hold and the recency line are
 * read from the path as the reader sees it (each word mapped, repeats folded: a negative path followed by the positive half
 * reads as the negative path alone); a path that reads UNKNOWN throughout as seen has no time facts and no recency line off
 * the board (the engine writes none for a path that is UNKNOWN throughout, and a clean job's dates are the board's). An
 * override whose word reads UNKNOWN off the board (UNKNOWN, CLEAR, TRUSTED) is shown alike: its word UNKNOWN, its line, its
 * signer and time to a reader at its level, and its reason to the board alone (the reason of an override to TRUSTED says
 * why).
 *
 * A subject with no row has not been checked. It reads `not_checked`, never UNKNOWN (UNKNOWN is a verdict).
 */

import { boardWord, nextShownStepAt, wordAt } from './intelStanding.js';
import { clearsDraws, levelOf, type IntelReader } from './intelReader.js';
import {
    INTEL_ADVISORY_SEVERITIES, INTEL_CARRIED_THREATS, INTEL_CONFIDENCE, INTEL_WORDS,
    type IntelAdvisorySeverity, type IntelCarriedThreat, type IntelConfidence, type IntelWord,
} from './intelVocab.js';

/** The stored row (intel_standings), mapped to camelCase. `lines` is the stored jsonb, untrusted until cleaned. */
export interface StoredStanding {
    readonly score: number;
    readonly decayWords: readonly IntelWord[];
    readonly decayAt: readonly string[];
    readonly overrideWord: IntelWord | null;
    readonly confidence: IntelConfidence;
    readonly reporters: number;
    readonly lines: readonly unknown[];
    readonly maxLevel: number;
    readonly markers: readonly number[];
    readonly clockAt: string | null;
    readonly held: boolean;
    readonly computedAt: string;
}

/** The subject's override, as intel_subjects holds it (its reason is the override's own). */
export interface StoredOverride {
    readonly word: IntelWord;
    readonly reason: string;
    readonly level: number;
    readonly at: string;
    readonly byId: number | null;
}

interface LineCommon { readonly value: number; readonly level: number; readonly markers: readonly number[] }
/** A line as a reader is shown it: its kind's facts, its value and what it draws on. Never a record id or a name. */
export type AssessmentLine =
    | (LineCommon & { readonly kind: 'corroboration'; readonly members: number; readonly reports: number })
    | (LineCommon & { readonly kind: 'pattern'; readonly incidents: number; readonly days: number; readonly placeKey: number })
    | (LineCommon & { readonly kind: 'advisory'; readonly severity: IntelAdvisorySeverity; readonly foreign: boolean })
    | (LineCommon & { readonly kind: 'foreign'; readonly reports: number; readonly sources: { readonly trusted: number; readonly accepted: number; readonly review: number } })
    | (LineCommon & { readonly kind: 'carried'; readonly from: Exclude<IntelCarriedThreat, 'none'>; readonly since: string })
    | (LineCommon & { readonly kind: 'recency'; readonly since: string; readonly steps: number; readonly held: boolean; readonly nextAt: string | null; readonly board: boolean })
    | (LineCommon & { readonly kind: 'ledger'; readonly jobs: number })
    | (LineCommon & { readonly kind: 'override'; readonly word: IntelWord });

export interface AssessmentOverride {
    readonly word: IntelWord;
    /** Null: withheld (off the board, an override whose word reads UNKNOWN there: UNKNOWN, CLEAR or TRUSTED alike). */
    readonly reason: string | null;
    readonly at: string;
    readonly byId: number | null;
}

export type IntelAssessment =
    | { readonly state: 'not_checked' }
    | {
        readonly state: 'checked';
        /** The one word, as this reader is shown it. */
        readonly word: IntelWord;
        /** Does the reader clear everything the assessment draws on? (The SQL sends the same fact on an Index row.) */
        readonly clearsAll: boolean;
        /** Null: withheld from this reader (never 0). */
        readonly score: number | null;
        readonly confidence: IntelConfidence | null;
        readonly reporters: number | null;
        /** When the word THIS reader sees next changes; null when withheld, under an override, or never. */
        readonly nextStepAt: string | null;
        readonly clockAt: string | null;
        readonly held: boolean | null;
        /** The word's path as this reader sees it (consecutive repeats folded); null when withheld. */
        readonly path: ReadonlyArray<{ readonly word: IntelWord; readonly at: string }> | null;
        readonly lines: readonly AssessmentLine[];
        readonly override: AssessmentOverride | null;
        /** When the row was computed; null when withheld (it goes with the score). */
        readonly computedAt: string | null;
    };

export const NOT_CHECKED: IntelAssessment = Object.freeze({ state: 'not_checked' as const });

const isWord = (v: unknown): v is IntelWord => typeof v === 'string' && (INTEL_WORDS as readonly string[]).includes(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isTime = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const markerList = (v: unknown): number[] | null => (Array.isArray(v) ? v.map((m) => (isInt(m) ? m : NaN)) : null);

/**
 * One stored line, rebuilt field by field for its kind (allowlist: a key the engine never wrote never leaves). A line
 * whose kind or facts do not parse is dropped, never guessed. Its markers keep any entry that is not an integer as NaN,
 * which nobody holds (so a damaged marker list withholds the line, never shows it).
 */
export function cleanLine(raw: unknown): (AssessmentLine & { readonly drawsMarkers: readonly number[] }) | null {
    if (!raw || typeof raw !== 'object') return null;
    const l = raw as Record<string, unknown>;
    const markers = markerList(l.markers);
    if (!isNum(l.value) || markers === null) return null;
    const common = { value: l.value, level: levelOf(l.maxLevel), markers: markers.filter((m) => !Number.isNaN(m)), drawsMarkers: markers };
    switch (l.kind) {
        case 'corroboration':
            return isInt(l.members) && isInt(l.reports) ? { kind: 'corroboration', members: l.members, reports: l.reports, ...common } : null;
        case 'pattern':
            return isInt(l.incidents) && isInt(l.days) && isInt(l.placeKey) ? { kind: 'pattern', incidents: l.incidents, days: l.days, placeKey: l.placeKey, ...common } : null;
        case 'advisory':
            return typeof l.severity === 'string' && (INTEL_ADVISORY_SEVERITIES as readonly string[]).includes(l.severity) && typeof l.foreign === 'boolean'
                ? { kind: 'advisory', severity: l.severity as IntelAdvisorySeverity, foreign: l.foreign, ...common } : null;
        case 'foreign': {
            const s = l.sources as Record<string, unknown> | null | undefined;
            return isInt(l.reports) && s && isInt(s.trusted) && isInt(s.accepted) && isInt(s.review)
                ? { kind: 'foreign', reports: l.reports, sources: { trusted: s.trusted, accepted: s.accepted, review: s.review }, ...common } : null;
        }
        case 'carried':
            return typeof l.from === 'string' && l.from !== 'none' && (INTEL_CARRIED_THREATS as readonly string[]).includes(l.from) && isTime(l.since)
                ? { kind: 'carried', from: l.from as Exclude<IntelCarriedThreat, 'none'>, since: l.since, ...common } : null;
        case 'recency':
            return isTime(l.since) && isInt(l.steps) && typeof l.held === 'boolean' && (l.nextAt === null || isTime(l.nextAt)) && typeof l.board === 'boolean'
                ? { kind: 'recency', since: l.since, steps: l.steps, held: l.held, nextAt: l.nextAt as string | null, board: l.board, ...common } : null;
        case 'ledger':
            return isInt(l.jobs) ? { kind: 'ledger', jobs: l.jobs, ...common } : null;
        case 'override':
            return isWord(l.word) ? { kind: 'override', word: l.word, ...common } : null;
        default:
            return null;
    }
}

/**
 * The path as a reader sees it: each word mapped for the board, repeats folded (the later of a run never shown), and for
 * each stored step the index of the step it is seen as.
 */
function seenPathOf(row: StoredStanding, board: boolean): { path: Array<{ word: IntelWord; at: string }>; seenIndex: number[] } {
    const path: Array<{ word: IntelWord; at: string }> = [];
    const seenIndex: number[] = [];
    for (let i = 0; i < row.decayWords.length; i++) {
        const word = boardWord(row.decayWords[i], board);
        if (path.length === 0 || path[path.length - 1].word !== word) path.push({ word, at: row.decayAt[i] });
        seenIndex.push(path.length - 1);
    }
    return { path, seenIndex };
}

/** Off the board, a path that reads UNKNOWN throughout says nothing: no clock, no hold, no path, no recency line, no cut change log. */
export function saysNothingOffBoard(row: StoredStanding, reader: Pick<IntelReader, 'board'>): boolean {
    if (reader.board) return false;
    const seen = seenPathOf(row, false);
    return seen.path.length === 1 && seen.path[0].word === 'unknown';
}

/** Is a stored row whole enough to read a word from? A broken path is a row nobody can read. */
export function readableRow(row: StoredStanding | null | undefined): row is StoredStanding {
    return !!row && Array.isArray(row.decayWords) && row.decayWords.length > 0
        && Array.isArray(row.decayAt) && row.decayAt.length === row.decayWords.length
        && row.decayWords.every(isWord) && row.decayAt.every(isTime)
        && (row.overrideWord === null || isWord(row.overrideWord))
        && (INTEL_CONFIDENCE as readonly string[]).includes(row.confidence)
        && Array.isArray(row.markers);
}

/**
 * The assessment for one reader at `now` (the server's clock). `override` is the subject's own (its reason); a reader who
 * does not clear its level is shown the word and nothing about it.
 */
export function projectAssessment(row: StoredStanding | null | undefined, override: StoredOverride | null, reader: IntelReader, now: string): IntelAssessment {
    if (!readableRow(row)) return NOT_CHECKED;
    const raw = row.overrideWord ?? wordAt(row, now);
    const word = boardWord(raw, reader.board);
    const clearsAll = clearsDraws(reader, { level: row.maxLevel, markers: row.markers });
    const seen = seenPathOf(row, reader.board);
    // Off the board, a path that reads UNKNOWN throughout says nothing: no clock, no hold, no path, no recency line.
    const timeFacts = clearsAll && !saysNothingOffBoard(row, reader);

    const lines: AssessmentLine[] = [];
    for (const rawLine of row.lines) {
        const line = cleanLine(rawLine);
        if (!line) continue;
        const { drawsMarkers, ...shown } = line;
        if (line.kind === 'ledger' && !reader.board) continue;
        // RECENCY reveals the score (its drop) and rests on the clock and the holds: the whole row's, never its own draws.
        if (line.kind === 'recency' && !timeFacts) continue;
        if (!clearsDraws(reader, { level: line.level, markers: drawsMarkers })) continue;
        if (shown.kind === 'override') {
            // Off the board an override to CLEAR or TRUSTED reads as one to UNKNOWN (its word mapped), never as a gap.
            lines.push({ ...shown, word: boardWord(shown.word, reader.board) });
        } else if (shown.kind === 'recency' && !reader.board) {
            // Its step and next step on the path as seen; a step the stored path does not hold is a damaged line (dropped).
            const at = shown.steps;
            if (at < 0 || at >= seen.seenIndex.length) continue;
            const steps = seen.seenIndex[at];
            lines.push({ ...shown, steps, nextAt: seen.path[steps + 1]?.at ?? null, board: false });
        } else {
            lines.push(shown as AssessmentLine);
        }
    }

    // The reason of an override whose word reads UNKNOWN off the board (UNKNOWN, CLEAR, TRUSTED) is the board's: an
    // override to TRUSTED says why there, and the three must read alike off it.
    const reasonShown = (w: IntelWord): boolean => reader.board || boardWord(w, false) !== 'unknown';
    const shownOverride = override && clearsDraws(reader, { level: override.level, markers: [] })
        ? { word: boardWord(override.word, reader.board), reason: reasonShown(override.word) ? override.reason : null, at: override.at, byId: override.byId }
        : null;

    return {
        state: 'checked',
        word,
        clearsAll,
        score: clearsAll ? row.score : null,
        confidence: clearsAll ? row.confidence : null,
        reporters: clearsAll ? row.reporters : null,
        nextStepAt: clearsAll ? nextShownStepAt({ override: row.overrideWord, decayWords: row.decayWords, decayAt: row.decayAt }, now, reader.board) : null,
        clockAt: timeFacts ? row.clockAt : null,
        held: timeFacts ? row.held : null,
        path: timeFacts && row.overrideWord === null ? seen.path : null,
        lines,
        override: shownOverride,
        computedAt: clearsAll ? row.computedAt : null,
    };
}

/** The word alone (the Index's, the chip's): the override, else the path at now, mapped for the board; null: not checked. */
export function shownWordOf(row: StoredStanding | null | undefined, reader: Pick<IntelReader, 'board'>, now: string): IntelWord | null {
    if (!readableRow(row)) return null;
    return boardWord(row.overrideWord ?? wordAt(row, now), reader.board);
}
