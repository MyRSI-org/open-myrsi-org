/**
 * Intelligence: the threat assessment, computed. THE ONLY PLACE ITS ARITHMETIC LIVES.
 *
 * One word per subject for the whole org, computed over every accepted record whatever its level or caveats, and
 * cached as ONE row. The SQL never adds anything up: it looks the word up in the row's decay path (`decay_words` /
 * `decay_at`). This module turns a subject's facts into that row.
 *
 *   - a record WEIGHS when it is accepted, a report or an encounter, not weightless, not carried from v15, and its
 *     weight is above 0: our member's sureness (first hand 1, second hand 0.5, rumour 0) or a partner source's tier
 *     (blocked is hidden entirely). Weight zero is weightless everywhere: it adds nothing, makes no pattern and moves
 *     no clock.
 *   - lines: CORROBORATION min(3, the sum over our members of their surest accepted report); PATTERN +2 (3 weighing
 *     sightings at one keyed catalogue place within 7 days, each more than an hour after the one before: sightings
 *     within an hour of each other are one incident, so they never count twice); ADVISORY the strongest open advisory
 *     (EXTREME 2, HIGH 1, CAUTION 0, NOTICE 0, times its source's weight when foreign); FOREIGN min(3, the sum over
 *     partner sources (org or feed) of their tier's weight); CARRIED the threshold of the highest v15 threat on file
 *     (Critical or High 6, Medium 4, Low 2; an advisory open when the floor was set carries High, as v15 raised such a
 *     subject to High), stepped down on the decay windows from the org's floor.
 *   - the word: 6 HOSTILE, 4 CAUTION, 2 WATCH; else the positive half from commercial facts only (1 clean job
 *     CLEAR, 5 TRUSTED), else UNKNOWN. Once a negative word has decayed away the positive half reads again.
 *   - decay: one step toward UNKNOWN per window with nothing new: 30 days at HOSTILE, 45 CAUTION, 60 WATCH, 90 CLEAR
 *     and TRUSTED. The negative clock starts at the newest weighing acceptance or negative advisory; an open negative
 *     advisory of our own holds it (a foreign one never does). Negative is EXTREME, HIGH or CAUTION: a NOTICE says
 *     nothing against the subject, so it neither holds the word nor restarts its clock. The positive half's clock is
 *     its newest clean job alone, never held.
 *   - confidence: independent reporters (our members by sureness, partner sources by tier) 0 / 1 / 2 / 3+ =
 *     unconfirmed / single source / corroborated / confirmed. It never changes the word.
 *   - an override replaces the word until an officer clears it; the score keeps running underneath.
 *
 * Nothing a reader is not cleared for reaches their browser); every line carries the highest classification level and
 * the union of limiting markers of what it draws on, and the row carries the union of every line and of what set the
 * clock. A line that reveals the score (RECENCY's drop) draws on every scoring line; a line that depends on the clock or
 * a hold draws on what set it and what held it. No record id and no name is in the row. The server shows a line, the
 * score or the confidence only to a reader who clears what it draws on. What the positive half decides (CLEAR, TRUSTED,
 * its dates) is the request board's alone: such a row and its recency line say `board`.
 *
 * PURE: no database, no network, no clock (the caller passes `now`). Imports only the vocabulary.
 */

import type {
    IntelAdvisorySeverity, IntelCarriedThreat, IntelConfidence, IntelRecordKind, IntelRecordOrigin, IntelReviewState,
    IntelSourceTier, IntelSureness, IntelWord,
} from './intelVocab.js';

// ── The numbers ──────────────────────────────────

export const HOSTILE_AT = 6;
export const CAUTION_AT = 4;
export const WATCH_AT = 2;
/** The positive half: clean jobs completed for us, only while nothing scores to WATCH. */
export const CLEAR_JOBS = 1;
export const TRUSTED_JOBS = 5;

export const DECAY_WINDOW_DAYS: Readonly<Record<Exclude<IntelWord, 'unknown'>, number>> = Object.freeze({
    hostile: 30, caution: 45, watch: 60, clear: 90, trusted: 90,
});

export const CORROBORATION_CAP = 3;
export const FOREIGN_CAP = 3;
export const SURENESS_WEIGHT: Readonly<Record<IntelSureness, number>> = Object.freeze({ first_hand: 1, second_hand: 0.5, rumour: 0 });
export const TIER_WEIGHT: Readonly<Record<Exclude<IntelSourceTier, 'blocked'>, number>> = Object.freeze({ trusted: 1, accepted: 0.5, review: 0 });
export const ADVISORY_POINTS: Readonly<Record<IntelAdvisorySeverity, number>> = Object.freeze({ extreme: 2, high: 1, caution: 0, notice: 0 });
export const PATTERN_INCIDENTS = 3;
export const PATTERN_DAYS = 7;
export const PATTERN_POINTS = 2;
/**
 * Sightings at one keyed place within this many minutes of each other are one incident: a pattern's three are each more
 * than this after the one before.
 */
export const INCIDENT_MINUTES = 60;
/** A v15 threat carries the threshold of the word it maps to. */
export const CARRIED_WORD: Readonly<Record<Exclude<IntelCarriedThreat, 'none'>, 'hostile' | 'caution' | 'watch'>> = Object.freeze({
    critical: 'hostile', high: 'hostile', medium: 'caution', low: 'watch',
});
/** v15 raised any subject with an Active or Standing caution note to High (DossierView's maxThreatLevel). */
export const OPEN_AT_FLOOR_CARRIES: Exclude<IntelCarriedThreat, 'none'> = 'high';

const DAY_MS = 86_400_000;
const THRESHOLD: Readonly<Record<'hostile' | 'caution' | 'watch' | 'unknown', number>> = { hostile: HOSTILE_AT, caution: CAUTION_AT, watch: WATCH_AT, unknown: 0 };
const CARRIED_RANK: Readonly<Record<Exclude<IntelCarriedThreat, 'none'>, number>> = { low: 1, medium: 2, high: 3, critical: 4 };

// ── Inputs ──────────────────────────────────────────────────────────────────────────────────────

export interface StandingRecordInput {
    readonly kind: IntelRecordKind;
    readonly state: IntelReviewState;
    readonly origin: IntelRecordOrigin;
    readonly weightless: boolean;
    /** The v15 threat frozen at the paste (intel_reports.carried_threat); null on every later record. */
    readonly carriedThreat: IntelCarriedThreat | null;
    /** The filer's sureness. Null (a stale tab's report) counts as first hand. */
    readonly sureness: IntelSureness | null;
    /** Our own records: the member who filed it (null once they are deleted: those count as one unknown member). */
    readonly reporterId: number | null;
    /** A partner's record: its source, 'org:<uuid>' or 'feed:<uuid>'. */
    readonly sourceKey: string | null;
    /** A partner's record: its source's tier. Null (no tier row) reads as review: counted as none. */
    readonly sourceTier: IntelSourceTier | null;
    readonly level: number;
    readonly markers: readonly number[];
    /** The keyed catalogue place (platform_locations.id); a free-text place never trips a pattern. */
    readonly placeKey: number | null;
    readonly occurredAt: string | null;
    readonly createdAt: string;
    /** When it was accepted. A record accepted after `now` is not on file yet and counts for nothing. */
    readonly acceptedAt: string | null;
}

/**
 * An advisory, as the store reads it from its `warrants` row:
 *   open     = isAdvisoryOpen(row) (lib/intelVocab.ts), the ONE open rule;
 *   closedAt = null while open, else row.closed_at ?? row.updated_at (v15 claims or cancels a note without a close time:
 *              its last change is the best close time on file). A closed advisory with no time at all holds nothing.
 */
export interface StandingAdvisoryInput {
    readonly severity: IntelAdvisorySeverity;
    /** Ours (no source feed). Only our own advisory holds the clock. */
    readonly own: boolean;
    readonly sourceKey: string | null;
    readonly sourceTier: IntelSourceTier | null;
    readonly level: number;
    readonly markers: readonly number[];
    readonly openedAt: string;
    readonly open: boolean;
    readonly closedAt: string | null;
}

export interface StandingInput {
    readonly now: string;
    /** intel_clock.decay_floor: decay never counts back past it. */
    readonly decayFloor: string | null;
    readonly records: readonly StandingRecordInput[];
    readonly advisories: readonly StandingAdvisoryInput[];
    /** The positive half's facts: jobs completed for us that went clean, and the newest one. */
    readonly commercial: { readonly cleanJobs: number; readonly lastCleanJobAt: string | null };
    readonly override: { readonly word: IntelWord; readonly level: number } | null;
}

// ── Output: the one row ─────────────────────────────────────────────────────────────────────────

interface LineBase { readonly value: number; readonly maxLevel: number; readonly markers: readonly number[] }
export type IntelLine =
    | (LineBase & { readonly kind: 'corroboration'; readonly members: number; readonly reports: number })
    | (LineBase & { readonly kind: 'pattern'; readonly incidents: number; readonly days: number; readonly placeKey: number })
    | (LineBase & { readonly kind: 'advisory'; readonly severity: IntelAdvisorySeverity; readonly foreign: boolean })
    | (LineBase & { readonly kind: 'foreign'; readonly reports: number; readonly sources: { readonly trusted: number; readonly accepted: number; readonly review: number } })
    | (LineBase & { readonly kind: 'carried'; readonly from: Exclude<IntelCarriedThreat, 'none'>; readonly since: string })
    | (LineBase & { readonly kind: 'recency'; readonly since: string; readonly steps: number; readonly held: boolean; readonly nextAt: string | null; readonly board: boolean })
    | (LineBase & { readonly kind: 'ledger'; readonly jobs: number; readonly board: true })
    | (LineBase & { readonly kind: 'override'; readonly word: IntelWord });

export interface IntelStandingRow {
    /** The sum of the scoring lines (corroboration, pattern, advisory, foreign, carried): what runs underneath. */
    readonly score: number;
    /** The computed word now (after decay). */
    readonly computedWord: IntelWord;
    /** What every surface shows now: the override, else the computed word. */
    readonly word: IntelWord;
    readonly override: IntelWord | null;
    readonly confidence: IntelConfidence;
    /** Independent reporters, by sureness and tier weight (the "5 independent"). */
    readonly reporters: number;
    readonly lines: readonly IntelLine[];
    /** The computed word's path: it reads decayWords[i] from decayAt[i] until the next entry (the SQL's lookup). */
    readonly decayWords: readonly IntelWord[];
    readonly decayAt: readonly string[];
    readonly clockAt: string | null;
    readonly held: boolean;
    /** The path reads the positive half somewhere: its dates and clock are the request board's alone. */
    readonly board: boolean;
    /** The union of every line and of what set the clock: what the whole assessment draws on. */
    readonly maxLevel: number;
    readonly markers: readonly number[];
}

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────

const ms = (iso: string): number => {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) throw new Error(`intelStanding: not a time: ${iso}`);
    return t;
};
const iso = (t: number): string => new Date(t).toISOString();
const tierWeight = (tier: IntelSourceTier | null): number => (tier === null || tier === 'blocked' ? 0 : TIER_WEIGHT[tier]);
const blocked = (x: { sourceTier: IntelSourceTier | null }): boolean => x.sourceTier === 'blocked';
const levelOf = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
const isPositive = (w: IntelWord): boolean => w === 'clear' || w === 'trusted';
/** EXTREME, HIGH and CAUTION say something against the subject; a NOTICE does not. */
export const isNegativeAdvisory = (a: { readonly severity: IntelAdvisorySeverity }): boolean => a.severity !== 'notice';

interface Draws { maxLevel: number; markers: Set<number> }
type Drawable = { readonly level: number; readonly markers: readonly number[] };
const draws = (): Draws => ({ maxLevel: 0, markers: new Set() });
function drawOn(d: Draws, x: Drawable): void {
    d.maxLevel = Math.max(d.maxLevel, levelOf(x.level));
    for (const m of x.markers) d.markers.add(m);
}
const drawAll = (d: Draws, from: Draws): void => drawOn(d, { level: from.maxLevel, markers: [...from.markers] });
const sealed = (d: Draws): { maxLevel: number; markers: number[] } => ({ maxLevel: d.maxLevel, markers: [...d.markers].sort((a, b) => a - b) });
/** The lowest-classified first: level, then fewer markers (the minimal draw that still justifies a line). */
const lowestFirst = (a: Drawable, b: Drawable): number => levelOf(a.level) - levelOf(b.level) || a.markers.length - b.markers.length;

/** The word a score reads, before decay. Below WATCH the positive half reads the clean jobs. */
export function wordOfScore(score: number, cleanJobs: number): IntelWord {
    if (score >= HOSTILE_AT) return 'hostile';
    if (score >= CAUTION_AT) return 'caution';
    if (score >= WATCH_AT) return 'watch';
    if (cleanJobs >= TRUSTED_JOBS) return 'trusted';
    if (cleanJobs >= CLEAR_JOBS) return 'clear';
    return 'unknown';
}

/** One step toward UNKNOWN. */
export function stepToward(w: IntelWord): IntelWord {
    switch (w) {
        case 'hostile': return 'caution';
        case 'caution': return 'watch';
        case 'trusted': return 'clear';
        default: return 'unknown';
    }
}

/** Confidence from independent reporters. */
export function confidenceOf(reporters: number): IntelConfidence {
    if (reporters >= 3) return 'confirmed';
    if (reporters >= 2) return 'corroborated';
    if (reporters >= 1) return 'single_source';
    return 'unconfirmed';
}

type Interval = readonly [number, number];

/** The wall time at which `effectiveMs` of unheld time has passed since `start` (null: a hold never ends first). */
function wallTimeAfter(start: number, effectiveMs: number, holds: readonly Interval[]): number | null {
    let t = start;
    let remaining = effectiveMs;
    for (const [hs, he] of holds) {
        if (he <= t) continue;
        if (hs > t) {
            const gap = hs - t;
            if (remaining <= gap) return t + remaining;
            remaining -= gap;
        }
        if (he === Infinity) return null;
        t = he;
    }
    return t + remaining;
}

function mergedHolds(intervals: Interval[]): Interval[] {
    const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
    const out: [number, number][] = [];
    for (const [s, e] of sorted) {
        const last = out[out.length - 1];
        if (last && s <= last[1]) last[1] = Math.max(last[1], e);
        else out.push([s, e]);
    }
    return out;
}

/** The path from `start`: one step per window of the word it is at, held time not counted. */
export function decayPath(start: number, first: IntelWord, holds: readonly Interval[]): { words: IntelWord[]; at: number[] } {
    const words: IntelWord[] = [first];
    const at: number[] = [start];
    let w = first;
    let elapsedDays = 0;
    while (w !== 'unknown') {
        elapsedDays += DECAY_WINDOW_DAYS[w];
        const due = wallTimeAfter(start, elapsedDays * DAY_MS, holds);
        if (due === null) break;
        w = stepToward(w);
        words.push(w);
        at.push(due);
    }
    return { words, at };
}

/** The word a path reads at time t (its first word before it starts). */
function pathWordAt(path: { words: readonly IntelWord[]; at: readonly number[] }, t: number): IntelWord {
    let w = path.words[0];
    for (let i = 0; i < path.words.length; i++) if (path.at[i] <= t) w = path.words[i];
    return w;
}

/**
 * The carried line's worth at time t: its word's threshold, stepped down from the floor on the decay windows, the time
 * an open advisory of our own held the clock not counted (the hold holds the carried word too).
 */
export function carriedValueAt(from: Exclude<IntelCarriedThreat, 'none'>, floor: number, t: number, holds: readonly Interval[] = []): number {
    const w = pathWordAt(decayPath(floor, CARRIED_WORD[from], holds), t);
    return w === 'hostile' || w === 'caution' || w === 'watch' ? THRESHOLD[w] : 0;
}

/**
 * The negative path, then the positive half once it has decayed away: from the instant the negative word reaches
 * UNKNOWN the word is whatever the positive path reads then, and the positive path's later steps follow.
 */
function mergePaths(neg: { words: IntelWord[]; at: number[] }, pos: { words: IntelWord[]; at: number[] } | null): { words: IntelWord[]; at: number[] } {
    const lastAt = neg.at.length - 1;
    if (!pos || neg.words[lastAt] !== 'unknown') return neg;
    const end = neg.at[lastAt];
    const words = neg.words.slice(0, lastAt);
    const at = neg.at.slice(0, lastAt);
    words.push(pos.at[0] <= end ? pathWordAt(pos, end) : 'unknown');
    at.push(end);
    for (let i = 0; i < pos.words.length; i++) {
        if (pos.at[i] <= end || pos.words[i] === words[words.length - 1]) continue;
        words.push(pos.words[i]);
        at.push(pos.at[i]);
    }
    return { words, at };
}

// ── The pattern's three ─────────────────────────────────────────────────────────────────────────

type Sighting = { readonly t: number } & Drawable;

/** The first index at or after `from` whose time is after `t` (the list sorted by time), else -1. */
function firstAfter(list: readonly Sighting[], t: number, from: number): number {
    let lo = from;
    let hi = list.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].t > t) hi = mid; else lo = mid + 1;
    }
    return lo < list.length ? lo : -1;
}

/**
 * Three sightings that make a pattern, if any: each more than INCIDENT_MINUTES after the one before, the third within
 * PATTERN_DAYS of the first. For each first the earliest second and then the earliest third is the best chain, so a list
 * with none of those has no pattern at all.
 */
function patternTriple(sightings: readonly Sighting[]): Sighting[] | null {
    const list = [...sightings].sort((a, b) => a.t - b.t);
    const gap = INCIDENT_MINUTES * 60_000;
    for (let i = 0; i < list.length; i++) {
        const j = firstAfter(list, list[i].t + gap, i + 1);
        if (j < 0) return null;
        const k = firstAfter(list, list[j].t + gap, j + 1);
        if (k < 0) return null;
        if (list[k].t - list[i].t <= PATTERN_DAYS * DAY_MS) return [list[i], list[j], list[k]];
    }
    return null;
}

/** Past this many distinct (level, caveats) classes at one place the marker union is not minimised (level still is). */
const PATTERN_CLASS_CAP = 16;

/**
 * The lowest-classified three that make a pattern at one place: the smallest level, then the fewest markers, over every
 * set of at most three (level, caveats) classes the sightings fall in. Exact up to PATTERN_CLASS_CAP classes; past it, the
 * lowest level whose sightings make one (its markers as they come). Whatever it returns is three real sightings, so the
 * line it draws on is never short.
 */
function lowestPatternTriple(list: readonly Sighting[]): Sighting[] | null {
    if (!patternTriple(list)) return null;
    const classKey = (x: Drawable): string => `${levelOf(x.level)}:${[...new Set(x.markers)].sort((a, b) => a - b).join(',')}`;
    const classes = new Map<string, { level: number; markers: number[] }>();
    for (const x of list) {
        const k = classKey(x);
        if (!classes.has(k)) classes.set(k, { level: levelOf(x.level), markers: [...new Set(x.markers)] });
    }
    const keys = [...classes.keys()].sort();
    if (keys.length > PATTERN_CLASS_CAP) {
        const levels = [...new Set(list.map((x) => levelOf(x.level)))].sort((a, b) => a - b);
        for (const level of levels) {
            const found = patternTriple(list.filter((x) => levelOf(x.level) <= level));
            if (found) return found;
        }
        return null;
    }
    const sets: { keys: string[]; level: number; size: number }[] = [];
    const push = (ks: string[]): void => {
        const cs = ks.map((k) => classes.get(k) as { level: number; markers: number[] });
        sets.push({ keys: ks, level: Math.max(...cs.map((x) => x.level)), size: new Set(cs.flatMap((x) => x.markers)).size });
    };
    for (let a = 0; a < keys.length; a++) {
        push([keys[a]]);
        for (let b = a + 1; b < keys.length; b++) {
            push([keys[a], keys[b]]);
            for (let c = b + 1; c < keys.length; c++) push([keys[a], keys[b], keys[c]]);
        }
    }
    sets.sort((x, y) => x.level - y.level || x.size - y.size || x.keys.join('|').localeCompare(y.keys.join('|')));
    for (const set of sets) {
        const allowed = new Set(set.keys);
        const found = patternTriple(list.filter((x) => allowed.has(classKey(x))));
        if (found) return found;
    }
    return null;
}

// ── The engine ──────────────────────────────────────────────────────────────────────────────────

const scoresAgainst = (r: StandingRecordInput): boolean =>
    r.state === 'accepted' && (r.kind === 'report' || r.kind === 'encounter') && !r.weightless
    && r.carriedThreat === null && r.origin !== 'v15' && !blocked(r);

type Carried = Exclude<IntelCarriedThreat, 'none'>;

export function computeStanding(input: StandingInput): IntelStandingRow {
    const now = ms(input.now);
    const floor = input.decayFloor === null ? null : ms(input.decayFloor);
    const at = (r: StandingRecordInput): number => ms(r.acceptedAt ?? r.createdAt);
    // On file at `now`: a record accepted (or filed) after now, or an advisory opened after now, counts for nothing yet.
    const records = input.records.filter((r) => !blocked(r) && at(r) <= now);
    const advisories = input.advisories.filter((a) => !blocked(a) && ms(a.openedAt) <= now);
    const scoring = records.filter(scoresAgainst);
    const own = scoring.filter((r) => r.origin === 'local');
    const foreign = scoring.filter((r) => r.origin === 'ext');
    const recordWeight = (r: StandingRecordInput): number => (r.origin === 'local' ? SURENESS_WEIGHT[r.sureness ?? 'first_hand'] : tierWeight(r.sourceTier));
    const weighing = scoring.filter((r) => recordWeight(r) > 0);

    // CORROBORATION: our members, each worth their surest accepted report.
    const memberWeight = new Map<string, number>();
    const corrobDraws = draws();
    for (const r of own) {
        const key = r.reporterId === null ? 'unknown' : String(r.reporterId);
        memberWeight.set(key, Math.max(memberWeight.get(key) ?? 0, recordWeight(r)));
        drawOn(corrobDraws, r);
    }
    const memberSum = [...memberWeight.values()].reduce((s, w) => s + w, 0);
    const corroboration = Math.min(CORROBORATION_CAP, memberSum);

    // FOREIGN: partner sources, each worth its tier.
    const sourceTier = new Map<string, IntelSourceTier | null>();
    const foreignDraws = draws();
    for (const r of foreign) {
        sourceTier.set(r.sourceKey ?? 'unknown', r.sourceTier);
        drawOn(foreignDraws, r);
    }
    const sources = { trusted: 0, accepted: 0, review: 0 };
    let sourceSum = 0;
    for (const t of sourceTier.values()) {
        const tier = t === null || t === 'blocked' ? 'review' : t;
        sources[tier] += 1;
        sourceSum += TIER_WEIGHT[tier];
    }
    const foreignValue = Math.min(FOREIGN_CAP, sourceSum);

    // PATTERN: 3 weighing sightings at one keyed place within 7 days, each more than INCIDENT_MINUTES after the one before
    // (sightings closer than that are one incident). The rule is monotone, so it can be drawn on: three sightings that make
    // it make it beside any others, and a reader who clears the three makes it from their own records whatever else they
    // clear (a rule whose incidents were bounded by every record would let a record the reader cannot see split or shift
    // theirs). The line draws on the lowest-classified three that make it, the lowest place of equals.
    const byPlace = new Map<number, Sighting[]>();
    for (const r of weighing) {
        if (r.placeKey === null) continue;
        const t = ms(r.occurredAt ?? r.createdAt);
        if (t > now) continue;
        byPlace.set(r.placeKey, [...(byPlace.get(r.placeKey) ?? []), { t, level: r.level, markers: r.markers }]);
    }
    let pattern: { placeKey: number; d: Draws } | null = null;
    for (const [placeKey, list] of [...byPlace.entries()].sort((a, b) => a[0] - b[0])) {
        const triple = lowestPatternTriple(list);
        if (!triple) continue;
        const d = draws();
        for (const x of triple) drawOn(d, x);
        if (!pattern || d.maxLevel < pattern.d.maxLevel || (d.maxLevel === pattern.d.maxLevel && d.markers.size < pattern.d.markers.size)) pattern = { placeKey, d };
    }
    const patternValue = pattern ? PATTERN_POINTS : 0;

    // ADVISORY: the strongest open one; a foreign advisory weighs by its source's tier. The line draws on that one alone
    // (it says the strongest, never how many are open: an open count would tell of advisories the reader cannot see).
    const openNow = advisories.filter((a) => a.open);
    const pointsOf = (a: StandingAdvisoryInput): number => ADVISORY_POINTS[a.severity] * (a.own ? 1 : tierWeight(a.sourceTier));
    const strongest = [...openNow].sort((a, b) => pointsOf(b) - pointsOf(a) || Number(b.own) - Number(a.own) || lowestFirst(a, b))[0] ?? null;
    const advisoryValue = strongest ? pointsOf(strongest) : 0;

    // THE HOLDS: every negative advisory of our own, from its opening to its close (an open one for ever). A NOTICE
    // holds nothing.
    const holdOf = (a: StandingAdvisoryInput): Interval => {
        const opened = ms(a.openedAt);
        if (a.open) return [opened, Infinity];
        return [opened, Math.max(opened, a.closedAt === null ? opened : ms(a.closedAt))];
    };
    const ownHolds = advisories.filter((a) => a.own && isNegativeAdvisory(a)).map((a) => ({ a, hold: holdOf(a) }));
    const holds = mergedHolds(ownHolds.map((x) => x.hold));
    /** Draw on every own advisory whose hold met (from, to]: it moved the path in that span. */
    const drawHolds = (d: Draws, from: number, to: number): void => {
        for (const x of ownHolds) if (x.hold[1] > from && x.hold[0] < to && x.hold[1] > x.hold[0]) drawOn(d, x.a);
    };

    // THE CLOCK: the newest weighing acceptance or negative advisory (own, or from a weighted source), never before the
    // floor; a NOTICE is no news against the subject and never restarts it. Of two at the same instant the
    // lowest-classified sets it.
    type Event = { t: number } & Drawable;
    const events: Event[] = [
        ...weighing.map((r) => ({ t: at(r), level: r.level, markers: r.markers })),
        ...advisories.filter((a) => isNegativeAdvisory(a) && (a.own || tierWeight(a.sourceTier) > 0)).map((a) => ({ t: ms(a.openedAt), level: a.level, markers: a.markers })),
    ];
    const newest = events.reduce<Event | null>((best, e) => (!best || e.t > best.t || (e.t === best.t && lowestFirst(e, best) < 0) ? e : best), null);
    let clock: number | null = newest ? newest.t : null;
    let clockEvent: Event | null = newest;
    if (floor !== null && (clock === null || clock < floor)) { clock = floor; clockEvent = null; }
    const clockDraws = draws();
    if (clockEvent) drawOn(clockDraws, clockEvent);

    // CARRIED: the highest v15 threat on file, worth its threshold, decayed from the floor to the clock with the holds
    // not counted. The carriers: accepted records carrying a v15 threat, and every advisory open when the floor was set
    // (v15 read such a subject as High). The line draws on the lowest-classified carrier of the top threat, on what set
    // the clock, and on the holds between the floor and the clock.
    let carried: { from: Carried; value: number; d: Draws } | null = null;
    if (floor !== null && clock !== null) {
        const carriers: Array<{ threat: Carried } & Drawable> = [
            ...records.filter((r) => r.state === 'accepted' && r.carriedThreat !== null && r.carriedThreat !== 'none')
                .map((r) => ({ threat: r.carriedThreat as Carried, level: r.level, markers: r.markers })),
            ...advisories.filter((a) => ms(a.openedAt) <= floor && holdOf(a)[1] > floor)
                .map((a) => ({ threat: OPEN_AT_FLOOR_CARRIES, level: a.level, markers: a.markers })),
        ];
        const top = carriers.reduce<Carried | null>((best, c) => (best === null || CARRIED_RANK[c.threat] > CARRIED_RANK[best] ? c.threat : best), null);
        if (top !== null) {
            const value = carriedValueAt(top, floor, clock, holds);
            if (value > 0) {
                const d = draws();
                drawOn(d, carriers.filter((c) => c.threat === top).sort(lowestFirst)[0]);
                if (clock > floor) { drawAll(d, clockDraws); drawHolds(d, floor, clock); }
                carried = { from: top, value, d };
            }
        }
    }

    const score = corroboration + patternValue + advisoryValue + foreignValue + (carried?.value ?? 0);
    const cleanJobs = Math.max(0, Math.floor(input.commercial.cleanJobs || 0));

    // THE PATH: the negative word from the clock, held by our open advisories; then the positive half, from its newest
    // clean job and never held, once the negative word has decayed away (or from the start, below WATCH).
    const negWord = wordOfScore(score, 0);
    const negStart = clock ?? now;
    const lastJob = input.commercial.lastCleanJobAt === null ? null : Math.min(ms(input.commercial.lastCleanJobAt), now);
    const posWord = wordOfScore(0, cleanJobs);
    const pos = posWord === 'unknown' ? null : decayPath(lastJob ?? now, posWord, []);
    const neg = negWord === 'unknown' ? null : decayPath(negStart, negWord, holds);
    const path = neg ? mergePaths(neg, pos) : pos ?? { words: ['unknown' as IntelWord], at: [negStart] };
    let steps = 0;
    for (let i = 0; i < path.at.length; i++) if (path.at[i] <= now) steps = i;
    const computedWord = path.words[steps];
    const board = path.words.some(isPositive);
    const inNegative = neg !== null && steps < neg.words.length && !isPositive(computedWord);
    const held = inNegative && holds.some(([s, e]) => s <= now && e > now);

    // ── The lines ──
    const lines: IntelLine[] = [];
    lines.push({ kind: 'corroboration', value: corroboration, members: memberWeight.size, reports: own.length, ...sealed(corrobDraws) });
    if (pattern) lines.push({ kind: 'pattern', value: PATTERN_POINTS, incidents: PATTERN_INCIDENTS, days: PATTERN_DAYS, placeKey: pattern.placeKey, ...sealed(pattern.d) });
    const advisoryDraws = draws();
    if (strongest) {
        drawOn(advisoryDraws, strongest);
        lines.push({ kind: 'advisory', value: advisoryValue, severity: strongest.severity, foreign: !strongest.own, ...sealed(advisoryDraws) });
    }
    if (foreign.length > 0) lines.push({ kind: 'foreign', value: foreignValue, reports: foreign.length, sources, ...sealed(foreignDraws) });
    if (carried && floor !== null) lines.push({ kind: 'carried', value: carried.value, from: carried.from, since: iso(floor), ...sealed(carried.d) });
    if (path.words.length > 1 || path.words[0] !== 'unknown') {
        // RECENCY says the drop (threshold of the decayed word minus the score), so it draws on every line that adds to
        // the score (a line worth nothing changes no sum), on what set the clock and on every hold that moved the path.
        const d = draws();
        if (corroboration > 0) drawAll(d, corrobDraws);
        if (pattern) drawAll(d, pattern.d); // its three weigh, so corroboration or foreign draws on them too
        if (advisoryValue > 0) drawAll(d, advisoryDraws);
        if (foreignValue > 0) drawAll(d, foreignDraws);
        if (carried) drawAll(d, carried.d);
        if (neg) { drawAll(d, clockDraws); drawHolds(d, negStart, Infinity); }
        const negSteps = neg ? Math.min(steps, neg.words.length - 1) : 0;
        const negNow = neg ? (inNegative ? computedWord : 'unknown') : 'unknown';
        const drop = negSteps === 0 && inNegative ? 0 : neg ? THRESHOLD[negNow as 'hostile' | 'caution' | 'watch' | 'unknown'] - score : 0;
        lines.push({
            kind: 'recency', value: drop, since: iso(neg ? negStart : path.at[0]), steps, held,
            nextAt: steps + 1 < path.at.length ? iso(path.at[steps + 1]) : null, board, ...sealed(d),
        });
    }
    if (cleanJobs > 0) lines.push({ kind: 'ledger', value: 0, jobs: cleanJobs, board: true, maxLevel: 0, markers: [] });
    if (input.override) lines.push({ kind: 'override', value: 0, word: input.override.word, maxLevel: levelOf(input.override.level), markers: [] });

    const all = draws();
    for (const l of lines) drawOn(all, { level: l.maxLevel, markers: l.markers });
    drawAll(all, clockDraws);
    const reporters = memberSum + sourceSum;

    return {
        score,
        computedWord,
        word: input.override ? input.override.word : computedWord,
        override: input.override ? input.override.word : null,
        confidence: confidenceOf(reporters),
        reporters,
        lines,
        decayWords: path.words,
        decayAt: path.at.map(iso),
        clockAt: neg ? iso(negStart) : pos ? iso(path.at[0]) : clock === null ? null : iso(clock),
        held,
        board,
        ...sealed(all),
    };
}

// ── Reading a stored row (the SQL's lookup, mirrored; no arithmetic) ─────────────────────────────

/** The computed word at `now`: the last path entry whose time has passed (intel_index_page does the same). */
export function wordAt(row: { readonly decayWords: readonly IntelWord[]; readonly decayAt: readonly string[] }, now: string): IntelWord {
    const t = ms(now);
    let w = row.decayWords[0];
    for (let i = 0; i < row.decayWords.length; i++) if (ms(row.decayAt[i]) <= t) w = row.decayWords[i];
    return w;
}

/**
 * The steps a stored row's computed word took on its own path after it was written and up to `now` (the decay nobody
 * wrote down): each one the word it left, the word it reached and when (the path entry's own time). None under an
 * override (the shown word is the override's) or for a row with no computed time. Comparisons only, as wordAt.
 */
export function passedSteps(
    row: { readonly override: IntelWord | null; readonly decayWords: readonly IntelWord[]; readonly decayAt: readonly string[]; readonly computedAt: string | null },
    now: string,
): Array<{ from: IntelWord; to: IntelWord; at: string }> {
    if (row.override !== null || row.computedAt === null) return [];
    const since = ms(row.computedAt);
    const until = ms(now);
    const steps: Array<{ from: IntelWord; to: IntelWord; at: string }> = [];
    let current = wordAt(row, row.computedAt);
    for (let i = 0; i < row.decayWords.length; i++) {
        const t = ms(row.decayAt[i]);
        if (t <= since || t > until || row.decayWords[i] === current) continue;
        steps.push({ from: current, to: row.decayWords[i], at: row.decayAt[i] });
        current = row.decayWords[i];
    }
    return steps;
}

/** A word as a reader sees it: CLEAR and TRUSTED read UNKNOWN off the request board. */
export const boardWord = (w: IntelWord, board: boolean): IntelWord => (!board && isPositive(w) ? 'unknown' : w);

/** What a reader is shown: the override, else the word at now; CLEAR and TRUSTED only for a board reader. */
export function shownWord(row: { readonly override: IntelWord | null; readonly decayWords: readonly IntelWord[]; readonly decayAt: readonly string[] }, now: string, board: boolean): IntelWord {
    return boardWord(row.override ?? wordAt(row, now), board);
}

/**
 * When the word this reader sees next changes (intel_index_page's next step, mirrored): the first path entry after now
 * whose word, as the reader sees it, differs from the one they see now. A reader off the board never learns a step of
 * the positive half (its CLEAR and TRUSTED read UNKNOWN, so they are no change). Null under an override.
 */
export function nextShownStepAt(row: { readonly override: IntelWord | null; readonly decayWords: readonly IntelWord[]; readonly decayAt: readonly string[] }, now: string, board: boolean): string | null {
    if (row.override !== null) return null;
    const t = ms(now);
    const seen = boardWord(wordAt(row, now), board);
    for (let i = 0; i < row.decayWords.length; i++) {
        if (ms(row.decayAt[i]) > t && boardWord(row.decayWords[i], board) !== seen) return row.decayAt[i];
    }
    return null;
}
