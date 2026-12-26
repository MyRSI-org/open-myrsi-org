// The threat assessment's arithmetic (lib/intelStanding.ts). Each rule has a case that fails if the rule is undone. A
// drift in the engine's constants is red.

import { describe, it, expect } from 'vitest';
import {
    computeStanding, wordAt, shownWord, nextShownStepAt, wordOfScore, confidenceOf, carriedValueAt, isNegativeAdvisory,
    HOSTILE_AT, CAUTION_AT, WATCH_AT, CLEAR_JOBS, TRUSTED_JOBS, DECAY_WINDOW_DAYS, SURENESS_WEIGHT, TIER_WEIGHT,
    ADVISORY_POINTS, PATTERN_INCIDENTS, PATTERN_DAYS, PATTERN_POINTS, CORROBORATION_CAP, FOREIGN_CAP, CARRIED_WORD, INCIDENT_MINUTES,
    type StandingRecordInput, type StandingAdvisoryInput, type StandingInput, type IntelLine, type IntelStandingRow,
} from '../lib/intelStanding';
import type { IntelSourceTier, IntelWord } from '../lib/intelVocab';

const T0 = '2026-11-01T00:00:00.000Z';
const DAY = 86_400_000;
const day = (n: number): string => new Date(Date.parse(T0) + n * DAY).toISOString();
const minute = (d: number, m: number): string => new Date(Date.parse(T0) + d * DAY + m * 60_000).toISOString();

function rec(p: Partial<StandingRecordInput> = {}): StandingRecordInput {
    return {
        kind: 'report', state: 'accepted', origin: 'local', weightless: false, carriedThreat: null, sureness: 'first_hand',
        reporterId: 1, sourceKey: null, sourceTier: null, level: 0, markers: [], placeKey: null, occurredAt: null,
        createdAt: T0, acceptedAt: T0, ...p,
    };
}
const members = (n: number, at = T0): StandingRecordInput[] =>
    Array.from({ length: n }, (_, i) => rec({ reporterId: i + 1, createdAt: at, acceptedAt: at }));
const partner = (tier: IntelSourceTier, key = 'feed:a', at = T0, p: Partial<StandingRecordInput> = {}): StandingRecordInput =>
    rec({ origin: 'ext', reporterId: null, sourceKey: key, sourceTier: tier, createdAt: at, acceptedAt: at, ...p });
function adv(p: Partial<StandingAdvisoryInput> = {}): StandingAdvisoryInput {
    return { severity: 'extreme', own: true, sourceKey: null, sourceTier: null, level: 0, markers: [], openedAt: T0, open: true, closedAt: null, ...p };
}
const closed = (opened: string, closedAt: string | null, p: Partial<StandingAdvisoryInput> = {}): StandingAdvisoryInput =>
    adv({ openedAt: opened, open: false, closedAt, ...p });
/** Three incidents at one keyed place on three days, filed first hand by member 1: a pattern worth 2. */
const patternOf = (place = 77, start = 0): StandingRecordInput[] => [0, 1, 2].map((d) =>
    rec({ reporterId: 1, placeKey: place, occurredAt: day(start + d), createdAt: day(start + d), acceptedAt: day(start + d) }));
function input(p: Partial<StandingInput> = {}): StandingInput {
    return { now: T0, decayFloor: null, records: [], advisories: [], commercial: { cleanJobs: 0, lastCleanJobAt: null }, override: null, ...p };
}
const line = <K extends IntelLine['kind']>(rows: readonly IntelLine[], kind: K): Extract<IntelLine, { kind: K }> | undefined =>
    rows.find((l): l is Extract<IntelLine, { kind: K }> => l.kind === kind);
const drawn = (l: { maxLevel: number; markers: readonly number[] } | undefined) => (l ? { maxLevel: l.maxLevel, markers: [...l.markers] } : undefined);
/** A reader at (level, held) who clears what a line draws on computes the same line from what they clear alone. */
const clearsAll = (d: { maxLevel: number; markers: readonly number[] }, level: number, held: readonly number[]): boolean =>
    d.maxLevel <= level && d.markers.every((m) => held.includes(m));
const visibleTo = (inp: StandingInput, level: number, held: readonly number[]): StandingInput => ({
    ...inp,
    records: inp.records.filter((r) => clearsAll({ maxLevel: r.level, markers: r.markers }, level, held)),
    advisories: inp.advisories.filter((a) => clearsAll({ maxLevel: a.level, markers: a.markers }, level, held)),
});
const bare = (l: IntelLine | undefined): Record<string, unknown> | undefined => {
    if (!l) return undefined;
    const { maxLevel: _level, markers: _markers, ...rest } = l;
    return rest;
};
/** The line a reader is SHOWN (they clear it), and the one their own records make; null when they are not shown it. */
function shownAndOwn(inp: StandingInput, kind: IntelLine['kind'], level: number, held: readonly number[]) {
    const full = line(computeStanding(inp).lines, kind);
    if (!full || !clearsAll(full, level, held)) return null;
    return { shown: bare(full), own: bare(line(computeStanding(visibleTo(inp, level, held)).lines, kind)) };
}
const v15 = (threat: StandingRecordInput['carriedThreat'], p: Partial<StandingRecordInput> = {}): StandingRecordInput =>
    rec({ origin: 'v15', carriedThreat: threat, sureness: null, createdAt: day(-200), acceptedAt: day(-200), ...p });

describe('the numbers are the \'s and Kestrel\'s (: fixed, never an org setting)', () => {
    it('thresholds 6 / 4 / 2 (WATCH at 2, not the simulator\'s 1.5), the positive half 1 / 5', () => {
        expect([HOSTILE_AT, CAUTION_AT, WATCH_AT, CLEAR_JOBS, TRUSTED_JOBS]).toEqual([6, 4, 2, 1, 5]);
        expect(wordOfScore(1.5, 0)).toBe('unknown');
        expect(wordOfScore(2, 0)).toBe('watch');
        expect(wordOfScore(3.99, 0)).toBe('watch');
        expect(wordOfScore(4, 0)).toBe('caution');
        expect(wordOfScore(5.5, 0)).toBe('caution');
        expect(wordOfScore(6, 0)).toBe('hostile');
    });
    it('decay windows 30 / 45 / 60, and 90 on the positive half', () => {
        expect(DECAY_WINDOW_DAYS).toEqual({ hostile: 30, caution: 45, watch: 60, clear: 90, trusted: 90 });
    });
    it('Sureness 1 / 0.5 / 0; tiers 1 / 0.5 / 0; advisory EXTREME 2, HIGH 1, CAUTION 0, NOTICE 0; pattern 3 in 7 days for 2', () => {
        expect(SURENESS_WEIGHT).toEqual({ first_hand: 1, second_hand: 0.5, rumour: 0 });
        expect(TIER_WEIGHT).toEqual({ trusted: 1, accepted: 0.5, review: 0 });
        expect(ADVISORY_POINTS).toEqual({ extreme: 2, high: 1, caution: 0, notice: 0 });
        expect([PATTERN_INCIDENTS, PATTERN_DAYS, PATTERN_POINTS, INCIDENT_MINUTES]).toEqual([3, 7, 2, 60]);
        expect([CORROBORATION_CAP, FOREIGN_CAP]).toEqual([3, 3]);
    });
    it('Critical and High carry HOSTILE (6), Medium CAUTION (4), Low WATCH (2)', () => {
        expect(CARRIED_WORD).toEqual({ critical: 'hostile', high: 'hostile', medium: 'caution', low: 'watch' });
    });
    it('confidence steps at 0 / 1 / 2 / 3+ reporters', () => {
        expect([0, 0.5, 1, 1.5, 2, 2.5, 3, 7].map(confidenceOf)).toEqual(
            ['unconfirmed', 'unconfirmed', 'single_source', 'single_source', 'corroborated', 'corroborated', 'confirmed', 'confirmed']);
    });
});

describe('The verdict shows its work (the matrix of its live inputs, on the day of the news)', () => {
    const REPORTERS = [0, 1, 2, 3, 4];
    const FOREIGN: Array<IntelSourceTier | null> = [null, 'trusted', 'accepted', 'review'];
    const JOBS = [0, 2, 17];
    const fw: Record<string, number> = { none: 0, trusted: 1, accepted: 0.5, review: 0 };
    for (const r of REPORTERS) for (const f of FOREIGN) for (const p of [false, true]) for (const a of [false, true]) for (const jobs of JOBS) {
        // The pattern's three incidents are member 1's: a member more only when nobody else has reported.
        const m = Math.max(r, p ? 1 : 0);
        const score = Math.min(3, m) + (p ? 2 : 0) + (a ? 2 : 0) + fw[f ?? 'none'];
        const word: IntelWord = score >= 6 ? 'hostile' : score >= 4 ? 'caution' : score >= 2 ? 'watch' : jobs >= 5 ? 'trusted' : jobs >= 1 ? 'clear' : 'unknown';
        const reporters = m + fw[f ?? 'none'];
        it(`${r} members, foreign ${f ?? 'nobody'}, pattern ${p}, EXTREME ${a}, ${jobs} jobs: ${word} at ${score}`, () => {
            const row = computeStanding(input({
                records: [...members(r), ...(f ? [partner(f)] : []), ...(p ? patternOf() : [])],
                advisories: a ? [adv()] : [],
                commercial: { cleanJobs: jobs, lastCleanJobAt: jobs ? T0 : null },
                now: day(2),
            }));
            expect(row.score).toBe(score);
            expect(row.word).toBe(word);
            expect(row.reporters).toBe(reporters);
            expect(row.confidence).toBe(confidenceOf(reporters));
        });
    }

    it('the canvas\'s own case: 4 members, the pattern, an open EXTREME, a trusted partner: +3 +2 +2 +1 = 8 HOSTILE, confirmed, 5 independent', () => {
        const row = computeStanding(input({
            records: [...members(4), partner('trusted', 'org:crimson'), ...patternOf()],
            advisories: [adv()],
            now: day(6),
        }));
        expect(row.lines.filter((l) => l.kind !== 'recency').map((l) => [l.kind, l.value])).toEqual([
            ['corroboration', 3], ['pattern', 2], ['advisory', 2], ['foreign', 1],
        ]);
        expect(row.score).toBe(8);
        expect(row.word).toBe('hostile');
        expect(row.confidence).toBe('confirmed');
        expect(row.reporters).toBe(5);
        // The canvas let decay run under the open advisory ("-3, decay has begun").
        const recency = line(row.lines, 'recency');
        expect(recency?.held).toBe(true);
        expect(recency?.value).toBe(0);
        expect(row.held).toBe(true);
    });

    it('the positive half lifts only while nothing scores to WATCH: 17 jobs beside a WATCH read WATCH', () => {
        const row = computeStanding(input({ records: members(2), commercial: { cleanJobs: 17, lastCleanJobAt: T0 } }));
        expect(row.word).toBe('watch');
        const ledger = line(row.lines, 'ledger');
        expect(ledger).toMatchObject({ value: 0, jobs: 17, board: true });
    });
});

describe('corroboration and independence', () => {
    it('one member counts once, at their surest report', () => {
        const row = computeStanding(input({ records: [rec({ reporterId: 7, sureness: 'rumour' }), rec({ reporterId: 7, sureness: 'second_hand' }), rec({ reporterId: 7 })] }));
        expect(line(row.lines, 'corroboration')).toMatchObject({ value: 1, members: 1, reports: 3 });
    });
    it('second hand is half, rumour is nothing', () => {
        const row = computeStanding(input({ records: [rec({ reporterId: 1, sureness: 'second_hand' }), rec({ reporterId: 2, sureness: 'second_hand' }), rec({ reporterId: 3, sureness: 'rumour' })] }));
        expect(line(row.lines, 'corroboration')?.value).toBe(1);
        expect(row.reporters).toBe(1);
    });
    it('caps at 3 (corroboration alone never reaches CAUTION)', () => {
        const row = computeStanding(input({ records: members(9) }));
        expect(line(row.lines, 'corroboration')?.value).toBe(3);
        expect(row.word).toBe('watch');
        expect(row.reporters).toBe(9);
    });
    it('a stale tab\'s report with no sureness counts as first hand', () => {
        expect(line(computeStanding(input({ records: [rec({ sureness: null })] })).lines, 'corroboration')?.value).toBe(1);
    });
    it('deleted members\' reports count as one unknown member', () => {
        expect(line(computeStanding(input({ records: [rec({ reporterId: null }), rec({ reporterId: null })] })).lines, 'corroboration')?.value).toBe(1);
    });
});

describe('only accepted, weighing records weigh (weight zero is weightless everywhere)', () => {
    for (const p of [
        { state: 'unverified' as const }, { state: 'rejected' as const }, { state: 'withdrawn' as const },
        { kind: 'decision' as const }, { kind: 'bulletin' as const }, { weightless: true }, { origin: 'v15' as const },
        { sureness: 'rumour' as const },
    ]) {
        it(`${JSON.stringify(p)} weighs nothing and does not move the clock`, () => {
            const row = computeStanding(input({ records: [...members(2), rec({ reporterId: 50, acceptedAt: day(20), createdAt: day(20), ...p })], now: day(70) }));
            expect(line(row.lines, 'corroboration')?.value).toBe(2);
            // WATCH from day 0 decays at day 60: a later weightless record must not have reset the clock.
            expect(row.word).toBe('unknown');
        });
    }
    it('a review-tier partner\'s record weighs nothing and does not move the clock', () => {
        const row = computeStanding(input({ records: [...members(2), partner('review', 'feed:r', day(20))], now: day(70) }));
        expect(row.word).toBe('unknown');
        expect(row.clockAt).toBe(day(0));
    });
    it('a review-tier partner\'s advisory does not move the clock either', () => {
        const row = computeStanding(input({ records: members(2), advisories: [adv({ severity: 'caution', own: false, sourceKey: 'feed:r', sourceTier: 'review', openedAt: day(20) })], now: day(70) }));
        expect(row.word).toBe('unknown');
    });
    it('an encounter weighs like a report', () => {
        expect(line(computeStanding(input({ records: [rec({ kind: 'encounter' }), rec({ kind: 'encounter', reporterId: 2 })] })).lines, 'corroboration')?.value).toBe(2);
    });
    it('a record accepted after now is not on file yet: no score, no clock', () => {
        const row = computeStanding(input({ records: [...members(2), rec({ reporterId: 3, createdAt: day(1), acceptedAt: day(9) })], now: day(5) }));
        expect(row.score).toBe(2);
        expect(row.clockAt).toBe(day(0));
    });
});

describe('foreign sources', () => {
    it('one source counts once however many records it sends', () => {
        const row = computeStanding(input({ records: [partner('trusted', 'feed:a'), partner('trusted', 'feed:a'), partner('trusted', 'feed:a')] }));
        expect(line(row.lines, 'foreign')).toMatchObject({ value: 1, reports: 3, sources: { trusted: 1, accepted: 0, review: 0 } });
    });
    it('independence per source org or feed; accepted is half, review nothing', () => {
        const row = computeStanding(input({ records: [partner('trusted', 'org:x'), partner('accepted', 'feed:b'), partner('review', 'feed:c')] }));
        expect(line(row.lines, 'foreign')).toMatchObject({ value: 1.5, sources: { trusted: 1, accepted: 1, review: 1 } });
        expect(row.reporters).toBe(1.5);
    });
    it('caps at 3', () => {
        const row = computeStanding(input({ records: ['a', 'b', 'c', 'd', 'e'].map((k) => partner('trusted', `org:${k}`)) }));
        expect(line(row.lines, 'foreign')?.value).toBe(3);
    });
    it('a source with no tier row counts as review', () => {
        expect(line(computeStanding(input({ records: [partner('trusted', 'feed:a', T0, { sourceTier: null })] })).lines, 'foreign')?.value).toBe(0);
    });
    it('a blocked source is hidden entirely: no line, no count, no advisory, no clock', () => {
        const row = computeStanding(input({
            records: [partner('blocked', 'org:z'), partner('blocked', 'org:z', T0, { placeKey: 5 })],
            advisories: [adv({ own: false, sourceKey: 'org:z', sourceTier: 'blocked' })],
        }));
        expect(line(row.lines, 'foreign')).toBeUndefined();
        expect(line(row.lines, 'advisory')).toBeUndefined();
        expect(row.score).toBe(0);
        expect(row.word).toBe('unknown');
        expect(row.clockAt).toBeNull();
    });
});

describe('the pattern (3 weighing sightings at one keyed catalogue place within 7 days, each more than an hour after the last)', () => {
    const at = (place: number | null, d: number, p: Partial<StandingRecordInput> = {}): StandingRecordInput =>
        rec({ reporterId: 99, placeKey: place, occurredAt: day(d), ...p });
    it('three in a week at one place: +2', () => {
        expect(line(computeStanding(input({ records: [at(1, 0), at(1, 3), at(1, 7)], now: day(8) })).lines, 'pattern')).toMatchObject({ value: 2, placeKey: 1 });
    });
    it('the week is 7 days inclusive and no more: three over 7.5 days, or eight, make none', () => {
        expect(line(computeStanding(input({ records: [at(1, 0), at(1, 3.5), at(1, 7.5)], now: day(9) })).lines, 'pattern')).toBeUndefined();
        expect(line(computeStanding(input({ records: [at(1, 0), at(1, 4), at(1, 8)], now: day(9) })).lines, 'pattern')).toBeUndefined();
    });
    it('three at different places: none', () => {
        expect(line(computeStanding(input({ records: [at(1, 0), at(2, 1), at(3, 2)] , now: day(3) })).lines, 'pattern')).toBeUndefined();
    });
    it('a free-text place never trips it', () => {
        expect(line(computeStanding(input({ records: [at(null, 0), at(null, 1), at(null, 2)], now: day(3) })).lines, 'pattern')).toBeUndefined();
    });
    it('two incidents: none', () => {
        expect(line(computeStanding(input({ records: [at(1, 0), at(1, 1)], now: day(2) })).lines, 'pattern')).toBeUndefined();
    });
    it('weightless, unverified and zero-weight incidents never count (a rumour, a review-tier partner)', () => {
        const two = [at(1, 0), at(1, 1)];
        for (const third of [at(1, 2, { weightless: true }), at(1, 2, { state: 'unverified' }), at(1, 2, { sureness: 'rumour' }),
            partner('review', 'feed:r', day(2), { placeKey: 1, occurredAt: day(2) })]) {
            expect(line(computeStanding(input({ records: [...two, third], now: day(3) })).lines, 'pattern')).toBeUndefined();
        }
        expect(line(computeStanding(input({ records: [...two, partner('accepted', 'feed:a', day(2), { placeKey: 1, occurredAt: day(2) })], now: day(3) })).lines, 'pattern'))
            .toMatchObject({ value: 2 });
    });
    it('it counts incidents, not records: three members reporting one interdiction (one place, one hour) are one incident', () => {
        const row = computeStanding(input({ records: [1, 2, 3].map((id, i) => rec({ reporterId: id, placeKey: 4, occurredAt: minute(0, i * 20) })), now: day(1) }));
        expect(line(row.lines, 'pattern')).toBeUndefined();
        expect(row.word).toBe('watch');
        const one = computeStanding(input({ records: [0, 1, 2].map(() => rec({ reporterId: 5, placeKey: 4, occurredAt: minute(0, 0) })), now: day(1) }));
        expect(line(one.lines, 'pattern')).toBeUndefined();
        expect(line(computeStanding(input({ records: [0, 61, 122].map((m) => rec({ reporterId: 5, placeKey: 4, occurredAt: minute(0, m) })), now: day(1) })).lines, 'pattern'))
            .toMatchObject({ value: 2 });
    });
    it('an incident dated after now does not count', () => {
        expect(line(computeStanding(input({ records: [at(1, 0), at(1, 1), at(1, 3, { acceptedAt: day(1) })], now: day(2) })).lines, 'pattern')).toBeUndefined();
    });
    it('a pattern adds once however many weeks repeat it', () => {
        expect(computeStanding(input({ records: [...[0, 1, 2, 20, 21, 22].map((d) => at(1, d))], now: day(23) })).score).toBe(3);
    });
    it('three sightings, each more than an hour after the one before, within 7 days (sightings an hour apart are one incident)', () => {
        const m = (d: number, mins: number, p: Partial<StandingRecordInput> = {}) => rec({ reporterId: 99, placeKey: 6, occurredAt: minute(d, mins), ...p });
        expect(line(computeStanding(input({ records: [m(0, 0), m(0, 60), m(0, 120)], now: day(1) })).lines, 'pattern')).toBeUndefined();
        expect(line(computeStanding(input({ records: [m(0, 0), m(0, 61), m(0, 122)], now: day(1) })).lines, 'pattern')).toMatchObject({ value: 2 });
        // An hour between the first two, more than an hour between them and the third: two incidents only.
        expect(line(computeStanding(input({ records: [m(0, 0), m(0, 59), m(0, 119)], now: day(1) })).lines, 'pattern')).toBeUndefined();
        // A lone sighting a week before does not stop the three that follow it.
        expect(line(computeStanding(input({ records: [m(0, 0), m(8, 0), m(9, 0), m(10, 0)], now: day(11) })).lines, 'pattern')).toMatchObject({ value: 2 });
    });
    it('A Secret sighting never shifts or splits Public ones into a pattern a Public reader is shown', () => {
        const S = { level: 5, markers: [6] };
        const m = (d: number, mins: number, p: Partial<StandingRecordInput> = {}) => rec({ reporterId: 99, placeKey: 7, occurredAt: minute(d, mins), ...p });
        // Shift: the Secret sighting on day 7 at 00:00 is what fits the week; its Public twin is 59 minutes later.
        const shift = input({ records: [m(0, 0), m(3, 0), m(7, 0, S), m(7, 59)], now: day(8) });
        expect(line(computeStanding(shift).lines, 'pattern')).toMatchObject({ value: 2, maxLevel: 5, markers: [6] });
        expect(shownAndOwn(shift, 'pattern', 0, [])).toBeNull();
        // Split: the Secret sighting at 00:00 is what parts two Public ones two minutes apart.
        const split = input({ records: [m(0, 0, S), m(0, 59), m(0, 61), m(3, 0)], now: day(4) });
        expect(line(computeStanding(split).lines, 'pattern')).toMatchObject({ value: 2, maxLevel: 5 });
        expect(shownAndOwn(split, 'pattern', 0, [])).toBeNull();
        // Chain: a Secret sighting just before a Public one must not stretch the week for the Public ones either.
        const chain = input({ records: [m(-1, 1439, S), m(0, 30), m(0, 61), m(3, 0), m(7, 45)], now: day(8) });
        const res = shownAndOwn(chain, 'pattern', 0, []);
        expect(res === null || JSON.stringify(res.shown) === JSON.stringify(res.own)).toBe(true);
        // Public sightings that make it alone: the Public reader is shown it, and makes it from their own.
        const plain = input({ records: [m(0, 0, S), m(0, 30), m(2, 0), m(4, 0)], now: day(5) });
        expect(shownAndOwn(plain, 'pattern', 0, [])).toEqual({ shown: expect.objectContaining({ value: 2, placeKey: 7 }), own: expect.objectContaining({ value: 2, placeKey: 7 }) });
    });
});

describe('advisories (a foreign one never holds)', () => {
    it('EXTREME +2, HIGH +1, CAUTION 0, NOTICE 0', () => {
        const v = (severity: StandingAdvisoryInput['severity']) => line(computeStanding(input({ advisories: [adv({ severity })] })).lines, 'advisory')?.value;
        expect([v('extreme'), v('high'), v('caution'), v('notice')]).toEqual([2, 1, 0, 0]);
    });
    it('the strongest one counts, never the sum, and the line never says how many are open', () => {
        const row = computeStanding(input({ advisories: [adv(), adv(), adv({ severity: 'high' })] }));
        expect(line(row.lines, 'advisory')).toMatchObject({ value: 2, severity: 'extreme' });
        expect(Object.keys(line(row.lines, 'advisory') ?? {})).not.toContain('open');
        expect(row.score).toBe(2);
    });
    it('a foreign advisory weighs by its source\'s tier', () => {
        const v = (tier: IntelSourceTier) => line(computeStanding(input({ advisories: [adv({ own: false, sourceKey: 'feed:f', sourceTier: tier })] })).lines, 'advisory')?.value;
        expect([v('trusted'), v('accepted'), v('review')]).toEqual([2, 1, 0]);
    });
    it('of two equally strong, our own is the strongest', () => {
        const row = computeStanding(input({ advisories: [adv({ own: false, sourceKey: 'feed:f', sourceTier: 'trusted' }), adv()] }));
        expect(line(row.lines, 'advisory')?.foreign).toBe(false);
    });
    it('a closed advisory weighs nothing; open is the row\'s open rule, whatever its close time says', () => {
        expect(line(computeStanding(input({ advisories: [closed(T0, day(1))], now: day(2) })).lines, 'advisory')).toBeUndefined();
        // v15 claimed it after the paste: closed, with no close time of its own.
        expect(line(computeStanding(input({ advisories: [closed(T0, null)], now: day(2) })).lines, 'advisory')).toBeUndefined();
    });
    it('an advisory opened after now counts for nothing yet', () => {
        const row = computeStanding(input({ records: members(2), advisories: [adv({ openedAt: day(3) })], now: day(2) }));
        expect(row.score).toBe(2);
        expect(line(row.lines, 'advisory')).toBeUndefined();
    });
    it('an open advisory of our own holds the clock: no step while it is open', () => {
        const row = computeStanding(input({ records: members(3), advisories: [adv({ severity: 'caution' })], now: day(400) }));
        expect(row.word).toBe('watch');
        expect(row.decayWords).toEqual(['watch']);
        expect(row.held).toBe(true);
    });
    it('the held time is not counted: the clock runs again from the rescind', () => {
        // WATCH; the advisory opened on day 10 (the clock's newest news) and held it to day 40: the step is at day 100.
        const row = computeStanding(input({ records: members(3), advisories: [closed(day(10), day(40), { severity: 'caution' })], now: day(89) }));
        expect(row.word).toBe('watch');
        expect(row.decayAt[1]).toBe(day(100));
    });
    it('a closed advisory with no close time on file holds nothing', () => {
        const row = computeStanding(input({ records: members(3), advisories: [closed(day(-5), null, { severity: 'caution' })], now: day(61) }));
        expect(row.word).toBe('unknown');
    });
    it('A NOTICE neither holds the word nor restarts its clock; a CAUTION, worth nothing, still holds', () => {
        // WATCH from three members on day 0. An open NOTICE of ours does not stop the step at day 60 (a CAUTION would).
        const notice = computeStanding(input({ records: members(3), advisories: [adv({ severity: 'notice' })], now: day(61) }));
        expect(notice.held).toBe(false);
        expect(notice.word).toBe('unknown');
        const caution = computeStanding(input({ records: members(3), advisories: [adv({ severity: 'caution' })], now: day(61) }));
        expect(caution.held).toBe(true);
        expect(caution.word).toBe('watch');
        // A NOTICE filed on day 50 is no news against the subject: the clock stays at day 0 and the word steps at day 60.
        const late = computeStanding(input({ records: members(3), advisories: [adv({ severity: 'notice', openedAt: day(50) })], now: day(61) }));
        expect(late.clockAt).toBe(T0);
        expect(late.decayAt[1]).toBe(day(60));
        expect(late.word).toBe('unknown');
        // A CAUTION filed on day 50 restarts it (and, open, holds it).
        const lateCaution = computeStanding(input({ records: members(3), advisories: [closed(day(50), day(51), { severity: 'caution' })], now: day(61) }));
        expect(lateCaution.clockAt).toBe(day(50));
        expect(lateCaution.word).toBe('watch');
        // A closed NOTICE that was open across the floor carries nothing it did not say: v15 never wrote one (no carrier change).
        expect(isNegativeAdvisory({ severity: 'notice' })).toBe(false);
        expect(['extreme', 'high', 'caution'].every((severity) => isNegativeAdvisory({ severity: severity as 'extreme' }))).toBe(true);
    });
    it('a foreign advisory never holds our clock', () => {
        const row = computeStanding(input({ records: members(3), advisories: [adv({ severity: 'caution', own: false, sourceKey: 'feed:f', sourceTier: 'trusted', openedAt: day(-1) })], now: day(60) }));
        expect(row.held).toBe(false);
        expect(row.word).toBe('unknown');
    });
});

describe('decay (one step toward UNKNOWN per window with nothing new)', () => {
    it('HOSTILE 30 days, then CAUTION 45, then WATCH 60, then UNKNOWN', () => {
        const recs = [...members(3), ...patternOf(5, -2), partner('trusted', 'org:p')]; // 3 + 2 + 1 = 6
        const at = (d: number) => computeStanding(input({ records: recs, now: day(d) })).word;
        expect([at(0), at(29), at(30), at(74), at(75), at(134), at(135)]).toEqual(['hostile', 'hostile', 'caution', 'caution', 'watch', 'watch', 'unknown']);
    });
    it('the path is the lookup the SQL makes: the word at any time is the last entry that has passed', () => {
        const row = computeStanding(input({ records: [...members(3), ...patternOf(5, -2), partner('trusted', 'org:p')] }));
        expect(row.decayWords).toEqual(['hostile', 'caution', 'watch', 'unknown']);
        expect(row.decayAt).toEqual([day(0), day(30), day(75), day(135)]);
        expect([10, 40, 100, 200].map((d) => wordAt(row, day(d)))).toEqual(['hostile', 'caution', 'watch', 'unknown']);
    });
    it('any acceptance resets the clock (on acceptance, not on filing)', () => {
        const recs = [...members(3), rec({ reporterId: 2, createdAt: day(1), acceptedAt: day(50) })];
        const row = computeStanding(input({ records: recs, now: day(100) }));
        expect(row.word).toBe('watch');
        expect(row.clockAt).toBe(day(50));
    });
    it('the recency line says the drop: HOSTILE 7 decayed to CAUTION reads -3 (total 4)', () => {
        const recs = [...members(3), ...patternOf(5, -2), partner('trusted', 'org:p'), partner('trusted', 'org:q')]; // 3+2+2 = 7
        const row = computeStanding(input({ records: recs, now: day(31) }));
        const recency = line(row.lines, 'recency');
        expect(row.score).toBe(7);
        expect(recency).toMatchObject({ steps: 1, value: -3, held: false, nextAt: day(75) });
        expect(row.lines.reduce((s, l) => s + l.value, 0)).toBe(4);
    });
    it('goodwill goes stale too: TRUSTED 90 days, CLEAR 90, then UNKNOWN; a new clean job resets it', () => {
        const at = (d: number, last = T0) => computeStanding(input({ commercial: { cleanJobs: 6, lastCleanJobAt: last }, now: day(d) })).word;
        expect([at(89), at(90), at(179), at(180)]).toEqual(['trusted', 'clear', 'clear', 'unknown']);
        expect(at(180, day(100))).toBe('trusted');
    });
    it('an UNKNOWN has no clock to run', () => {
        const row = computeStanding(input({ now: day(500) }));
        expect(row.decayWords).toEqual(['unknown']);
        expect(line(row.lines, 'recency')).toBeUndefined();
    });
    it('decay never counts back past the org\'s floor', () => {
        const recs = members(3, day(-100)); // accepted long before the paste
        const at = (d: number) => computeStanding(input({ records: recs, decayFloor: T0, now: day(d) })).word;
        expect([at(59), at(60)]).toEqual(['watch', 'unknown']);
        const unfloored = computeStanding(input({ records: recs, decayFloor: null, now: day(1) })).word;
        expect(unfloored).toBe('unknown');
    });
});

describe('the positive half: its own clock, never moved or held by bad news, and back once a bad word decays', () => {
    it('a WATCH that decays gives way to the clean ledger: 17 jobs, the latest on day 300, read TRUSTED on day 301', () => {
        const row = computeStanding(input({ records: members(2), commercial: { cleanJobs: 17, lastCleanJobAt: day(300) }, now: day(301) }));
        expect(row.word).toBe('trusted');
        expect(row.decayWords).toEqual(['watch', 'unknown', 'trusted', 'clear', 'unknown']);
        expect(row.decayAt).toEqual([day(0), day(60), day(300), day(390), day(480)]);
    });
    it('a clean job while the WATCH stands reads from the moment the WATCH lapses', () => {
        const row = computeStanding(input({ records: members(2), commercial: { cleanJobs: 17, lastCleanJobAt: day(30) }, now: day(70) }));
        expect(row.word).toBe('trusted');
        expect(row.decayWords).toEqual(['watch', 'trusted', 'clear', 'unknown']);
        expect(row.decayAt).toEqual([day(0), day(60), day(120), day(210)]);
    });
    it('news that weighs below WATCH does not restart goodwill: 6 jobs on day 0, a second-hand report on day 150, UNKNOWN on day 200', () => {
        const row = computeStanding(input({ records: [rec({ sureness: 'second_hand', createdAt: day(150), acceptedAt: day(150) })], commercial: { cleanJobs: 6, lastCleanJobAt: T0 }, now: day(200) }));
        expect(row.word).toBe('unknown');
    });
    it('an open advisory of our own never holds the positive half', () => {
        const row = computeStanding(input({ advisories: [adv({ severity: 'caution', openedAt: day(10) })], commercial: { cleanJobs: 6, lastCleanJobAt: T0 }, now: day(2000) }));
        expect(row.word).toBe('unknown');
        expect(row.held).toBe(false);
    });
});

describe('Release day carries v15\'s word exactly, then decays from deploy', () => {
    for (const [threat, word, value] of [['critical', 'hostile', 6], ['high', 'hostile', 6], ['medium', 'caution', 4], ['low', 'watch', 2]] as const) {
        it(`a v15 ${threat} report reads ${word} on day one (Carried from v15 +${value})`, () => {
            const row = computeStanding(input({ records: [v15(threat), v15('low', { reporterId: 2 })], decayFloor: T0, now: T0 }));
            expect(row.word).toBe(word);
            expect(line(row.lines, 'carried')).toMatchObject({ value, from: threat, since: T0 });
        });
    }
    it('the highest threat carries whatever sits beside it', () => {
        const a = computeStanding(input({ records: [v15('medium', { reporterId: 1 }), v15('critical', { reporterId: 2 })], decayFloor: T0 }));
        expect([a.word, line(a.lines, 'carried')?.from, line(a.lines, 'carried')?.value]).toEqual(['hostile', 'critical', 6]);
        const b = computeStanding(input({ records: [v15('high', { reporterId: 1 }), v15('medium', { reporterId: 2 }), v15('low', { reporterId: 3 })], decayFloor: T0 }));
        expect([b.word, line(b.lines, 'carried')?.from]).toEqual(['hostile', 'high']);
        const c = computeStanding(input({ records: [v15('low', { reporterId: 1 }), v15('medium', { reporterId: 2 })], decayFloor: T0 }));
        expect([c.word, line(c.lines, 'carried')?.from]).toEqual(['caution', 'medium']);
    });
    for (const state of ['rejected', 'withdrawn', 'unverified'] as const) {
        it(`a ${state} v15 report carries nothing`, () => {
            const row = computeStanding(input({ records: [v15('critical', { state })], decayFloor: T0 }));
            expect(row.word).toBe('unknown');
            expect(line(row.lines, 'carried')).toBeUndefined();
        });
    }
    it('a None-only subject carries nothing (a no-threat report is not a caution)', () => {
        const row = computeStanding(input({ records: [v15('none')], decayFloor: T0 }));
        expect(row.word).toBe('unknown');
        expect(line(row.lines, 'carried')).toBeUndefined();
    });
    it('the v15 reports weigh nothing on their own', () => {
        const row = computeStanding(input({ records: [v15('high'), v15('high', { reporterId: 2 }), v15('high', { reporterId: 3 })], decayFloor: T0 }));
        expect(line(row.lines, 'corroboration')).toMatchObject({ value: 0, reports: 0 });
        expect(row.score).toBe(6);
        expect(row.confidence).toBe('unconfirmed');
    });
    it('the carried word decays on the windows from the floor: 30 HOSTILE, 45 CAUTION, 60 WATCH', () => {
        const at = (d: number) => computeStanding(input({ records: [v15('critical')], decayFloor: T0, now: day(d) })).word;
        expect([at(29), at(30), at(74), at(75), at(134), at(135)]).toEqual(['hostile', 'caution', 'caution', 'watch', 'watch', 'unknown']);
    });
    it('a new accepted record adds to the DECAYED carried line, never the full one', () => {
        const row = computeStanding(input({ records: [v15('high'), rec({ reporterId: 8, createdAt: day(40), acceptedAt: day(40) })], decayFloor: T0, now: day(41) }));
        expect(line(row.lines, 'carried')?.value).toBe(4);
        expect(row.score).toBe(5);
        expect(row.word).toBe('caution');
        expect(carriedValueAt('high', Date.parse(T0), Date.parse(day(40)))).toBe(4);
    });
    it('an open advisory of our own holds the carried word too: accepting hostile news never LOWERS the word', () => {
        const note = adv({ severity: 'caution', openedAt: day(-150) });
        const before = computeStanding(input({ records: [v15('high')], advisories: [note], decayFloor: T0, now: day(40) }));
        const after = computeStanding(input({ records: [v15('high'), rec({ reporterId: 8, createdAt: day(40), acceptedAt: day(40) })], advisories: [note], decayFloor: T0, now: day(40) }));
        expect([before.word, line(before.lines, 'carried')?.value]).toEqual(['hostile', 6]);
        expect([after.word, line(after.lines, 'carried')?.value, after.score]).toEqual(['hostile', 6, 7]);
        expect(carriedValueAt('high', Date.parse(T0), Date.parse(day(40)), [[Date.parse(day(-150)), Infinity]])).toBe(6);
    });
    it('a caution note open on day one carries High, as v15 read it (DossierView raised the subject to High)', () => {
        const low = computeStanding(input({ records: [v15('low')], advisories: [adv({ severity: 'high', openedAt: day(-100) })], decayFloor: T0 }));
        expect([low.word, line(low.lines, 'carried')?.from]).toEqual(['hostile', 'high']);
        const caution = computeStanding(input({ advisories: [adv({ severity: 'caution', openedAt: day(-100) })], decayFloor: T0 }));
        expect([caution.word, line(caution.lines, 'carried')?.value]).toEqual(['hostile', 6]);
        expect(computeStanding(input({ advisories: [adv({ openedAt: day(-100) })], decayFloor: T0 })).word).toBe('hostile');
        // An imported one too (v15 counted every Active or Standing note): it carries, and decays from the floor.
        const imported = adv({ severity: 'caution', own: false, sourceKey: 'feed:f', sourceTier: 'accepted', openedAt: day(-100) });
        expect(computeStanding(input({ advisories: [imported], decayFloor: T0, now: day(29) })).word).toBe('hostile');
        expect(computeStanding(input({ advisories: [imported], decayFloor: T0, now: day(30) })).word).toBe('caution');
    });
    it('a note closed before the floor, or opened after it, carries nothing', () => {
        expect(computeStanding(input({ advisories: [closed(day(-100), day(-1), { severity: 'caution' })], decayFloor: T0 })).word).toBe('unknown');
        const after = computeStanding(input({ advisories: [adv({ severity: 'caution', openedAt: day(1) })], decayFloor: T0, now: day(2) }));
        expect(line(after.lines, 'carried')).toBeUndefined();
    });
    it('a note v15 claimed after the paste (closed, its last change the close) still carried on day one', () => {
        const row = computeStanding(input({ advisories: [closed(day(-100), day(5), { severity: 'caution' })], decayFloor: T0, now: day(6) }));
        expect([row.word, line(row.lines, 'carried')?.value]).toEqual(['hostile', 6]);
    });
    it('imported v15 reports are carried too, and drop out with a source later blocked', () => {
        const imported = v15('high', { origin: 'ext', sourceKey: 'feed:old', sourceTier: 'accepted' });
        const row = computeStanding(input({ records: [imported], decayFloor: T0 }));
        expect(row.word).toBe('hostile');
        expect(row.score).toBe(6);
        expect(line(row.lines, 'foreign')).toBeUndefined();
        expect(computeStanding(input({ records: [{ ...imported, sourceTier: 'blocked' }], decayFloor: T0 })).word).toBe('unknown');
    });
    it('an automated caution-note copy, weightless itself, still counts in the carried line (it was in v15\'s word)', () => {
        const row = computeStanding(input({ records: [v15('high', { weightless: true })], decayFloor: T0 }));
        expect(row.word).toBe('hostile');
        expect(line(row.lines, 'corroboration')?.value).toBe(0);
    });
    it('the carried line goes with the records that carried it', () => {
        expect(computeStanding(input({ records: [], decayFloor: T0 })).word).toBe('unknown');
    });
});

describe('the override', () => {
    it('the word stands until cleared; the score runs underneath; the row draws on the override\'s level', () => {
        const row = computeStanding(input({ records: members(3), override: { word: 'hostile', level: 2 }, now: day(500) }));
        expect(row.word).toBe('hostile');
        expect(row.override).toBe('hostile');
        expect(row.computedWord).toBe('unknown');
        expect(row.score).toBe(3);
        expect(line(row.lines, 'override')).toMatchObject({ word: 'hostile', maxLevel: 2 });
        expect(shownWord(row, day(900), false)).toBe('hostile');
        expect(computeStanding(input({ records: [rec()], override: { word: 'hostile', level: 4 } })).maxLevel).toBe(4);
    });
    it('no override: the computed word', () => {
        expect(computeStanding(input({ records: members(3) })).word).toBe('watch');
    });
});

describe('One row, and what each line draws on', () => {
    it('every line carries the highest level and the union of markers of what it draws on; the row the union of all', () => {
        const row = computeStanding(input({
            records: [rec({ reporterId: 1, level: 3, markers: [9] }), rec({ reporterId: 2, level: 1, markers: [4] }), partner('trusted', 'org:p', T0, { level: 5, markers: [2] })],
            advisories: [adv({ severity: 'high', level: 2, markers: [7] })],
        }));
        expect(drawn(line(row.lines, 'corroboration'))).toEqual({ maxLevel: 3, markers: [4, 9] });
        expect(drawn(line(row.lines, 'foreign'))).toEqual({ maxLevel: 5, markers: [2] });
        expect(drawn(line(row.lines, 'advisory'))).toEqual({ maxLevel: 2, markers: [7] });
        expect(row.maxLevel).toBe(5);
        expect(row.markers).toEqual([2, 4, 7, 9]);
    });
    it('a line that counts a record draws on it even when it weighs nothing (its count tells of it)', () => {
        expect(drawn(line(computeStanding(input({ records: [rec({ sureness: 'rumour', level: 5, markers: [1] })] })).lines, 'corroboration'))).toEqual({ maxLevel: 5, markers: [1] });
        expect(drawn(line(computeStanding(input({ records: [partner('review', 'feed:r', T0, { level: 5, markers: [1] })] })).lines, 'foreign'))).toEqual({ maxLevel: 5, markers: [1] });
    });
    it('the pattern draws on the lowest-classified three sightings that make it', () => {
        const at = (d: number, level: number, markers: number[] = []) => rec({ reporterId: 99, placeKey: 3, occurredAt: day(d), level, markers });
        expect(drawn(line(computeStanding(input({ records: [at(0, 4, [1]), at(1, 0), at(2, 1), at(3, 0)], now: day(4) })).lines, 'pattern'))).toEqual({ maxLevel: 1, markers: [] });
        // The classified one last, so only the window that holds all four can leave it out.
        expect(drawn(line(computeStanding(input({ records: [at(0, 0), at(1, 1), at(2, 0), at(3, 4, [1])], now: day(4) })).lines, 'pattern'))).toEqual({ maxLevel: 1, markers: [] });
        // An incident is shown by its lowest-classified record.
        const merged = [rec({ reporterId: 1, placeKey: 3, occurredAt: minute(0, 0), level: 6 }), rec({ reporterId: 2, placeKey: 3, occurredAt: minute(0, 10) }), at(1, 0), at(2, 0)];
        expect(drawn(line(computeStanding(input({ records: merged, now: day(3) })).lines, 'pattern'))).toEqual({ maxLevel: 0, markers: [] });
        // The level first, then the fewest markers: three at level 0 under a caveat beat three at level 3 under none.
        const lowFirst = [at(0, 0, [1]), at(1, 0, [1]), at(2, 0, [1]), at(3, 3), at(4, 3), at(5, 3)];
        expect(drawn(line(computeStanding(input({ records: lowFirst, now: day(6) })).lines, 'pattern'))).toEqual({ maxLevel: 0, markers: [1] });
        // Of two places at one level, the one with fewer markers.
        const elsewhere = (place: number, d: number, markers: number[]) => rec({ reporterId: 99, placeKey: place, occurredAt: day(d), markers });
        const two = [elsewhere(1, 0, [1]), elsewhere(1, 1, [1]), elsewhere(1, 2, [1]), elsewhere(2, 0, []), elsewhere(2, 1, []), elsewhere(2, 2, [])];
        expect(line(computeStanding(input({ records: two, now: day(3) })).lines, 'pattern')).toMatchObject({ placeKey: 2, maxLevel: 0, markers: [] });
    });
    it('the advisory line draws on the strongest alone, the lowest-classified of equals', () => {
        expect(drawn(line(computeStanding(input({ advisories: [adv({ level: 5, markers: [1] }), adv({ level: 0 })] })).lines, 'advisory'))).toEqual({ maxLevel: 0, markers: [] });
        expect(drawn(line(computeStanding(input({ advisories: [adv({ level: 0 }), adv({ severity: 'high', level: 5, markers: [3] }), adv({ severity: 'caution', level: 5, markers: [3] })] })).lines, 'advisory')))
            .toEqual({ maxLevel: 0, markers: [] });
    });
    it('the recency line says the score, so it draws on every line that adds to it (a Secret report and a Public one, day 62)', () => {
        const row = computeStanding(input({ records: [rec({ reporterId: 1, level: 4 }), rec({ reporterId: 2, level: 0, createdAt: day(1), acceptedAt: day(1) })], now: day(62) }));
        expect(line(row.lines, 'recency')?.value).toBe(-2);
        expect(line(row.lines, 'recency')?.maxLevel).toBe(4);
    });
    it('recency draws on the carried line (a v15 carrier at level 5 is all the score there is)', () => {
        const row = computeStanding(input({ records: [v15('high', { level: 5, markers: [3] })], decayFloor: T0, now: day(1) }));
        expect(line(row.lines, 'carried')).toMatchObject({ value: 6, maxLevel: 5, markers: [3] });
        expect(drawn(line(row.lines, 'recency'))).toEqual({ maxLevel: 5, markers: [3] });
    });
    it('recency draws on the foreign line, older than the acceptance that set the clock', () => {
        const row = computeStanding(input({ records: [partner('trusted', 'org:p', T0, { level: 5, markers: [4] }),
            rec({ reporterId: 1, createdAt: day(1), acceptedAt: day(1) }), rec({ reporterId: 2, createdAt: day(1), acceptedAt: day(1) })], now: day(2) }));
        expect(line(row.lines, 'foreign')).toMatchObject({ value: 1, maxLevel: 5 });
        expect(line(row.lines, 'recency')?.since).toBe(day(1));
        expect(drawn(line(row.lines, 'recency'))).toEqual({ maxLevel: 5, markers: [4] });
    });
    it('recency draws on the advisory line: a partner\'s EXTREME at level 5 that neither set nor held the clock', () => {
        const row = computeStanding(input({ records: [rec({ reporterId: 1, createdAt: day(1), acceptedAt: day(1) }), rec({ reporterId: 2, createdAt: day(1), acceptedAt: day(1) })],
            advisories: [adv({ own: false, sourceKey: 'feed:f', sourceTier: 'trusted', level: 5, markers: [2], openedAt: T0 })], now: day(2) }));
        expect(line(row.lines, 'advisory')).toMatchObject({ value: 2, foreign: true, maxLevel: 5 });
        expect(row.word).toBe('caution');
        expect(line(row.lines, 'recency')?.since).toBe(day(1));
        expect(drawn(line(row.lines, 'recency'))).toEqual({ maxLevel: 5, markers: [2] });
    });
    it('recency draws on the classified acceptance that set its clock', () => {
        const row = computeStanding(input({ records: [rec({ reporterId: 1 }), rec({ reporterId: 2 }), rec({ reporterId: 3, level: 5, markers: [6], createdAt: day(10), acceptedAt: day(10) })], now: day(11) }));
        expect(line(row.lines, 'recency')?.since).toBe(day(10));
        expect(drawn(line(row.lines, 'recency'))).toEqual({ maxLevel: 5, markers: [6] });
        // A clock set by something no scoring line draws on: a trusted partner's CAUTION (worth 0) at level 6.
        const quiet = computeStanding(input({ records: members(2), advisories: [adv({ severity: 'caution', own: false, sourceKey: 'feed:f', sourceTier: 'trusted', level: 6, openedAt: day(10) })], now: day(11) }));
        expect(line(quiet.lines, 'recency')?.since).toBe(day(10));
        expect(line(quiet.lines, 'recency')?.maxLevel).toBe(6);
        expect(quiet.maxLevel).toBe(6);
    });
    it('recency draws on a closed classified hold that moved the path, and the row draws on recency', () => {
        const row = computeStanding(input({ records: members(2), advisories: [closed(day(-5), day(40), { severity: 'caution', level: 4, markers: [9] })], now: day(41) }));
        expect(line(row.lines, 'recency')?.nextAt).toBe(day(100));
        expect(drawn(line(row.lines, 'recency'))).toEqual({ maxLevel: 4, markers: [9] });
        expect(line(row.lines, 'advisory')).toBeUndefined();
        expect([row.maxLevel, row.markers]).toEqual([4, [9]]);
    });
    it('recency never draws on a line worth nothing, or on a foreign advisory that neither set nor held the clock', () => {
        const row = computeStanding(input({ records: [rec({ reporterId: 1, createdAt: day(5), acceptedAt: day(5) }), rec({ reporterId: 2, createdAt: day(5), acceptedAt: day(5) })],
            advisories: [adv({ severity: 'caution', own: false, sourceKey: 'feed:f', sourceTier: 'trusted', level: 6, openedAt: day(1) })], now: day(6) }));
        expect(line(row.lines, 'recency')?.maxLevel).toBe(0);
    });
    it('the carried line draws on what set the clock past the floor, and on the holds between', () => {
        const row = computeStanding(input({ records: [v15('high'), rec({ reporterId: 8, sureness: 'second_hand', level: 3, markers: [5], createdAt: day(40), acceptedAt: day(40) })], decayFloor: T0, now: day(41) }));
        expect(line(row.lines, 'carried')?.value).toBe(4);
        expect(drawn(line(row.lines, 'carried'))).toEqual({ maxLevel: 3, markers: [5] });
        const heldBy = computeStanding(input({ records: [v15('high'), rec({ reporterId: 8, createdAt: day(40), acceptedAt: day(40) })], advisories: [closed(day(10), day(25), { severity: 'caution', level: 7 })], decayFloor: T0, now: day(41) }));
        expect(line(heldBy.lines, 'carried')).toMatchObject({ value: 6, maxLevel: 7 });
        const atFloor = computeStanding(input({ records: [v15('high', { level: 2, markers: [3] }), v15('low', { level: 6 })], decayFloor: T0, now: T0 }));
        expect(drawn(line(atFloor.lines, 'carried'))).toEqual({ maxLevel: 2, markers: [3] });
    });
    it('the carried line draws on the lowest-classified carrier of its threat; the clock on the lowest of a tie', () => {
        const row = computeStanding(input({ records: [v15('high', { level: 5, markers: [2] }), v15('high', { reporterId: 2 })], decayFloor: T0 }));
        expect(drawn(line(row.lines, 'carried'))).toEqual({ maxLevel: 0, markers: [] });
        const tie = computeStanding(input({ records: [v15('high'), rec({ reporterId: 8, level: 5, createdAt: day(40), acceptedAt: day(40) }), rec({ reporterId: 9, createdAt: day(40), acceptedAt: day(40) })], decayFloor: T0, now: day(41) }));
        expect(line(tie.lines, 'carried')?.maxLevel).toBe(0);
    });
    it('the row draws on what set the clock even with no line left (a closed Secret advisory, below WATCH)', () => {
        const row = computeStanding(input({ records: [rec({ sureness: 'second_hand' })], advisories: [closed(day(3), day(4), { severity: 'caution', level: 5, markers: [8] })], now: day(5) }));
        expect(row.clockAt).toBe(day(3));
        expect([row.maxLevel, row.markers]).toEqual([5, [8]]);
    });
    it('the row carries no record id and no name, only counts and catalogue keys', () => {
        const row = computeStanding(input({ records: [rec({ reporterId: 4242 }), partner('trusted', 'org:secret-partner-uuid')] }));
        const text = JSON.stringify(row);
        expect(text).not.toContain('4242');
        expect(text).not.toContain('secret-partner-uuid');
    });
    it('confidence never changes the word', () => {
        const a = computeStanding(input({ records: [rec({ reporterId: 1 }), rec({ reporterId: 2 })] }));
        const b = computeStanding(input({ records: [partner('trusted', 'org:a'), partner('trusted', 'org:b')] }));
        expect([a.word, b.word]).toEqual(['watch', 'watch']);
        expect([a.confidence, b.confidence]).toEqual(['corroborated', 'corroborated']);
    });
});

describe('Every line a reader clears is the one their own records compute', () => {
    it('a seeded sweep: 3,000 subjects heavy with patterns, holds, caveats and v15 carriers, three readers', () => {
        let seed = 20261013;
        const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
        const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
        const LEVELS = [0, 0, 3, 5];
        const MARKS: number[][] = [[], [], [1], [2], [1, 2]];
        const READERS: Array<[number, number[]]> = [[0, []], [3, [1]], [5, [1, 2]]];
        const KINDS: IntelLine['kind'][] = ['corroboration', 'pattern', 'advisory', 'foreign', 'carried', 'recency'];
        const leaks: unknown[] = [];
        const shownByKind: Record<string, number> = {};
        for (let i = 0; i < 3000; i++) {
            const tierOf: Record<string, IntelSourceTier> = { 'org:a': pick(['trusted', 'accepted', 'review']), 'org:b': pick(['trusted', 'accepted', 'review']), 'feed:x': pick(['trusted', 'accepted', 'review']) };
            const heavy = rnd() < 0.5;
            const records: StandingRecordInput[] = Array.from({ length: 1 + Math.floor(rnd() * (heavy ? 7 : 5)) }, () => {
                const foreign = rnd() < 0.2;
                const d = heavy ? 5 + Math.floor(rnd() * 10) : Math.floor(rnd() * 40) - 20;
                const key = foreign ? pick(['org:a', 'org:b']) : null;
                const base = rec({
                    origin: foreign ? 'ext' : 'local', reporterId: foreign ? null : 1 + Math.floor(rnd() * 3), sourceKey: key, sourceTier: key ? tierOf[key] : null,
                    sureness: pick(['first_hand', 'first_hand', 'second_hand', 'rumour'] as const), level: pick(LEVELS), markers: pick(MARKS),
                    placeKey: heavy ? pick([1, 1, 1, 2]) : pick([null, 1, 1, 2]), occurredAt: minute(d, pick([0, 30, 59, 61, 90, 125, 1439])),
                    createdAt: day(d), acceptedAt: day(d + 1),
                });
                return rnd() < 0.12
                    ? { ...base, origin: 'v15' as const, carriedThreat: pick(['low', 'medium', 'high', 'critical'] as const), sureness: null, createdAt: day(-60), acceptedAt: day(-60), occurredAt: null }
                    : base;
            });
            const advisories: StandingAdvisoryInput[] = Array.from({ length: Math.floor(rnd() * 3) }, () => {
                const opened = Math.floor(rnd() * 50) - 40;
                const open = rnd() < 0.5;
                const own = rnd() < 0.7;
                return adv({ severity: pick(['extreme', 'high', 'caution', 'notice'] as const), own, sourceKey: own ? null : 'feed:x', sourceTier: own ? null : tierOf['feed:x'],
                    level: pick(LEVELS), markers: pick(MARKS), openedAt: day(opened), open, closedAt: open ? null : day(opened + Math.floor(rnd() * 30)) });
            });
            const inp = input({ records, advisories, decayFloor: day(-30), now: day(25), commercial: { cleanJobs: pick([0, 0, 2, 6]), lastCleanJobAt: day(-10) } });
            const full = computeStanding(inp);
            for (const [level, held] of READERS) {
                const own = computeStanding(visibleTo(inp, level, held));
                for (const kind of KINDS) {
                    const shown = line(full.lines, kind);
                    if (!shown || !clearsAll(shown, level, held)) continue;
                    shownByKind[kind] = (shownByKind[kind] ?? 0) + 1;
                    if (JSON.stringify(bare(shown)) !== JSON.stringify(bare(line(own.lines, kind)))) leaks.push({ i, kind, level, held, shown: bare(shown), own: bare(line(own.lines, kind)) });
                }
                if (clearsAll(full, level, held)
                    && JSON.stringify([full.decayWords, full.decayAt, full.confidence]) !== JSON.stringify([own.decayWords, own.decayAt, own.confidence])) {
                    leaks.push({ i, kind: 'row', level, held });
                }
            }
        }
        expect(leaks.slice(0, 2)).toEqual([]);
        for (const kind of KINDS) expect(shownByKind[kind] ?? 0).toBeGreaterThan(50);
    });
    it('a pattern sweep: Public and Secret sightings at one place around the hour and the week\'s edge, read by a Public reader', () => {
        let seed = 7;
        const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
        const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
        let shown = 0;
        const leaks: unknown[] = [];
        for (let i = 0; i < 2000; i++) {
            const records = Array.from({ length: 3 + Math.floor(rnd() * 4) }, (_, k) => {
                const d = pick([0, 0, 3, 3, 7, 7]);
                return rec({ reporterId: k + 1, placeKey: 1, level: pick([0, 0, 5]), occurredAt: minute(d, pick([0, 30, 59, 61, 90, 121])), createdAt: day(d), acceptedAt: day(d) });
            });
            const res = shownAndOwn(input({ records, now: day(8) }), 'pattern', 0, []);
            if (!res) continue;
            shown++;
            if (JSON.stringify(res.shown) !== JSON.stringify(res.own)) leaks.push({ i, sightings: records.map((r) => [r.occurredAt, r.level]) });
        }
        expect(leaks.slice(0, 2)).toEqual([]);
        expect(shown).toBeGreaterThan(300);
    });
});

describe('reading the row (the SQL lookup, mirrored)', () => {
    it('CLEAR and TRUSTED read UNKNOWN for a reader who is not on the board', () => {
        const row = computeStanding(input({ commercial: { cleanJobs: 6, lastCleanJobAt: T0 } }));
        expect(shownWord(row, T0, true)).toBe('trusted');
        expect(shownWord(row, T0, false)).toBe('unknown');
        expect(shownWord(row, day(100), true)).toBe('clear');
        expect(shownWord(row, day(100), false)).toBe('unknown');
    });
    it('a row that reads the positive half says so, and its steps are the board\'s alone', () => {
        const ledger: IntelStandingRow = computeStanding(input({ commercial: { cleanJobs: 6, lastCleanJobAt: T0 }, now: day(1) }));
        expect(ledger.board).toBe(true);
        expect(line(ledger.lines, 'recency')?.board).toBe(true);
        expect(nextShownStepAt(ledger, day(1), true)).toBe(day(90));
        expect(nextShownStepAt(ledger, day(1), false)).toBeNull();
        // A WATCH beside a clean ledger: off the board the reader learns when the WATCH lapses, never what follows.
        const mixed = computeStanding(input({ records: members(2), commercial: { cleanJobs: 6, lastCleanJobAt: day(30) }, now: day(31) }));
        expect(mixed.decayWords).toEqual(['watch', 'trusted', 'clear', 'unknown']);
        expect(nextShownStepAt(mixed, day(10), false)).toBe(day(60));
        expect(nextShownStepAt(mixed, day(70), false)).toBeNull();
        expect(nextShownStepAt(mixed, day(70), true)).toBe(day(120));
        expect(computeStanding(input({ records: members(2) })).board).toBe(false);
    });
    it('no next step under an override', () => {
        expect(nextShownStepAt(computeStanding(input({ records: members(3), override: { word: 'caution', level: 0 } })), T0, true)).toBeNull();
    });
    it('HOSTILE reads HOSTILE whoever reads it', () => {
        const row = computeStanding(input({ records: [...members(3), ...patternOf(), partner('trusted', 'org:p', T0, { level: 9 })], now: day(2) }));
        expect([shownWord(row, day(2), true), shownWord(row, day(2), false)]).toEqual(['hostile', 'hostile']);
    });
});
